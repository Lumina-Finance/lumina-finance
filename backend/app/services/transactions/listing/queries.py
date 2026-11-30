"""Transaction listing query builders"""

import uuid
from collections.abc import Sequence
from datetime import date
from typing import Literal

import sqlalchemy as sa
from sqlalchemy import ColumnElement, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import MappedColumn

from app.models.category import Category
from app.models.merchant import Merchant
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction
from app.services.transactions.access_helpers import accessible_account_ids_subquery

# The values a request may name for the order of the list and how its tags are matched. The routes take
# them as they are, so the API description states them
TransactionSortField = Literal["dt", "amount", "created_at", "updated_at"]
SortOrder = Literal["asc", "desc"]
TagMatch = Literal["all", "any"]

# Sortable fields mapped to their SQLAlchemy column objects
_SORT_FIELDS: dict[TransactionSortField, MappedColumn] = {
    "dt": Transaction.dt,
    "amount": Transaction.amount,
    "created_at": Transaction.created_at,
    "updated_at": Transaction.updated_at,
}

# Filter fields mapped to their SQLAlchemy column objects
_FILTER_FIELDS: dict[str, MappedColumn] = {
    "account_id": Transaction.account_id,
    "category_id": Transaction.category_id,
    "merchant_id": Transaction.merchant_id,
    "currency": Transaction.currency,
}


def build_transaction_listing_query(
    *,
    user_id: uuid.UUID,
    account_ids: list[uuid.UUID] | None,
    category_ids: list[uuid.UUID] | None,
    merchant_ids: list[uuid.UUID] | None,
    currencies: list[str] | None,
    tag_ids: list[uuid.UUID] | None,
    tag_match: TagMatch,
    min_amount: int | None,
    max_amount: int | None,
    amount_currency: str | None,
    from_date: date | None,
    to_date: date | None,
    search_text: str | None,
    sort_by: TransactionSortField,
    sort_order: SortOrder,
    limit: int | None,
    offset: int | None,
    extra_conditions: Sequence[ColumnElement[bool]] = (),
    leading_order: Sequence[ColumnElement] = (),
    nearest_amount: tuple[int, str] | None = None,
):
    """Build the SQL query for a filtered transaction page

    Args:
        user_id: Identifier for the user requesting transactions
        account_ids: Optional accounts to keep, matching any selected account
        category_ids: Optional categories to keep, matching any selected category
        merchant_ids: Optional merchants to keep, matching any selected merchant
        currencies: Optional transaction currencies to keep, matching any selected currency
        tag_ids: Optional tags to filter by, combined per ``tag_match``
        tag_match: ``all`` to require every selected tag, ``any`` to require at least one
        min_amount: Optional inclusive lower bound on the amount magnitude in ``amount_currency`` minor units
        max_amount: Optional inclusive upper bound on the amount magnitude in ``amount_currency`` minor units
        amount_currency: Currency the amount bounds are expressed in, required when a bound is set
        from_date: Optional inclusive start date for transaction dates
        to_date: Optional inclusive end date for transaction dates
        search_text: Optional text search across merchant name and notes
        sort_by: Transaction field used for ordering
        sort_order: Sort direction, either ``asc`` or ``desc``
        limit: Maximum number of transactions to return, or None for every match
        offset: Number of transactions to skip before returning rows, or None for none
        extra_conditions: Further conditions every row must meet. They may name the category, which a
            date-sorted query has joined
        leading_order: Ordering that date sorting applies before the nearest amount, such as how likely a
            match each row is
        nearest_amount: Optional amount magnitude in minor units and its currency. Date sorting then puts the
            transactions in that currency with exactly that magnitude first, then the nearest magnitudes,
            and then the other currencies, each group newest first

    Returns:
        A SQLAlchemy selectable for the requested transactions
    """
    accessible_account_ids_query = accessible_account_ids_subquery(user_id)
    transaction_query = select(Transaction).where(Transaction.account_id.in_(accessible_account_ids_query), *extra_conditions)

    # Each multi-value filter keeps a transaction when its field matches any of the selected values
    list_filters = {
        "account_id": account_ids,
        "category_id": category_ids,
        "merchant_id": merchant_ids,
        "currency": currencies,
    }
    for field_name, field_values in list_filters.items():
        if field_values:
            transaction_query = transaction_query.where(_FILTER_FIELDS[field_name].in_(field_values))

    if tag_ids:
        transaction_query = transaction_query.where(_has_tags(tag_ids, tag_match))

    # Amounts are stored in each transaction's own currency minor units and are not comparable across
    # currencies, so the range is matched as a magnitude within the single requested currency
    if min_amount is not None or max_amount is not None:
        transaction_query = transaction_query.where(Transaction.currency == amount_currency)
        if min_amount is not None:
            transaction_query = transaction_query.where(sa.func.abs(Transaction.amount) >= min_amount)
        if max_amount is not None:
            transaction_query = transaction_query.where(sa.func.abs(Transaction.amount) <= max_amount)

    if from_date is not None:
        transaction_query = transaction_query.where(Transaction.dt >= from_date)
    if to_date is not None:
        transaction_query = transaction_query.where(Transaction.dt <= to_date)

    # Date sorting includes related names as tie-breakers, so it needs the category and merchant joins
    merchant_is_joined = False
    if sort_by == "dt":
        transaction_query = transaction_query.join(Category, Category.id == Transaction.category_id).outerjoin(
            Merchant, Transaction.merchant_id == Merchant.id
        )
        merchant_is_joined = True

    if search_text is not None:
        search_pattern = f"%{_escape_like(search_text)}%"
        if not merchant_is_joined:
            transaction_query = transaction_query.outerjoin(Merchant, Transaction.merchant_id == Merchant.id)
        transaction_query = transaction_query.where(Transaction.notes.ilike(search_pattern) | Merchant.name.ilike(search_pattern))

    if sort_by == "dt":
        if limit is not None and not leading_order and nearest_amount is None:
            transaction_query = transaction_query.where(_within_date_page(transaction_query, sort_order, (offset or 0) + limit))
        transaction_query = transaction_query.order_by(
            *leading_order,
            *_nearest_amount_order(nearest_amount),
            *_date_sort_order(sort_order, _tag_names()),
        )
    else:
        sort_column = _SORT_FIELDS[sort_by]
        primary_order = sort_column.desc() if sort_order == "desc" else sort_column.asc()
        transaction_query = transaction_query.order_by(primary_order, Transaction.id)
    # The export reads every match, so it passes neither bound
    if limit is not None:
        transaction_query = transaction_query.limit(limit)
    if offset is not None:
        transaction_query = transaction_query.offset(offset)
    return transaction_query


def _has_tags(tag_ids: list[uuid.UUID], tag_match: TagMatch) -> ColumnElement[bool]:
    """Build the condition a transaction meets when it carries the selected tags

    The tag links are looked up by each transaction's own id, so their read rule is checked only for
    the user's transactions, never every user's links to the selected tags

    Args:
        tag_ids: Selected tag identifiers to match against
        tag_match: ``all`` to require every selected tag, ``any`` to require at least one

    Returns:
        A SQLAlchemy condition on the transaction
    """
    own_selected_links = (TransactionTag.transaction_id == Transaction.id) & TransactionTag.tag_id.in_(tag_ids)
    if tag_match == "all":
        # Requiring every tag means the row must link to as many distinct selected tags as were selected
        return select(sa.func.count(sa.distinct(TransactionTag.tag_id))).where(own_selected_links).scalar_subquery() == len(tag_ids)
    return sa.exists().where(own_selected_links)


def _escape_like(value: str) -> str:
    """Escape LIKE-special characters so user input is matched literally

    Args:
        value: Raw search text supplied by the user

    Returns:
        Search text escaped for a SQL ``LIKE`` expression
    """
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _tag_names():
    """Build a transaction's tag names, folded and in order, as a stable date-sort tie breaker

    Worked out for each transaction from its own links, so the links' read rule is checked only for
    the user's transactions, never every user's links

    Returns:
        A SQLAlchemy scalar subquery of the names joined by commas, or null for an untagged transaction
    """
    tag_name = sa.func.lower(Tag.name)
    return (
        select(sa.func.string_agg(tag_name, aggregate_order_by(",", tag_name)))
        .select_from(TransactionTag)
        .join(Tag, Tag.id == TransactionTag.tag_id)
        .where(TransactionTag.transaction_id == Transaction.id)
        .scalar_subquery()
    )


def _within_date_page(filtered_query, sort_order: SortOrder, rows_through_page: int) -> ColumnElement[bool]:
    """Build the condition that keeps only the rows a date-sorted page can be drawn from

    Date sorting orders by date and creation time before its costlier tie-breakers, such as the
    tag names worked out for each row. The page's last row has the same date and creation time as
    the row in that place when only those two are sorted, so every row of the page has that date
    and creation time or comes before it, and the rows left out all come after the page. The page
    is then sorted from those rows alone, rather than every row the filters match

    Args:
        filtered_query: The listing query with its filters and joins, before ordering and paging
        sort_order: Sort direction, either ``asc`` or ``desc``
        rows_through_page: How many rows come before the page ends, its offset and its limit

    Returns:
        A SQLAlchemy condition on the transaction, true for every row when fewer rows match
    """
    if sort_order == "desc":
        key_order = (Transaction.dt.desc(), Transaction.created_at.desc())
    else:
        key_order = (Transaction.dt.asc(), Transaction.created_at.asc())
    # A common table expression, so the key is found once however many times the condition reads it
    last_key = (
        filtered_query.with_only_columns(Transaction.dt, Transaction.created_at)
        .order_by(*key_order)
        .offset(rows_through_page - 1)
        .limit(1)
        .cte("page_last_key")
    )
    row_key = sa.tuple_(Transaction.dt, Transaction.created_at)
    last_row_key = select(last_key.c.dt, last_key.c.created_at).scalar_subquery()
    last_date = select(last_key.c.dt).scalar_subquery()

    # The date alone repeats what the pair says, so the date index can find the rows
    if sort_order == "desc":
        within_page = (Transaction.dt >= last_date) & (row_key >= last_row_key)
    else:
        within_page = (Transaction.dt <= last_date) & (row_key <= last_row_key)

    # Fewer matching rows than the page reaches leave no last key, so every row stays
    return ~sa.exists(select(last_key.c.dt)) | within_page


def _nearest_amount_order(nearest_amount: tuple[int, str] | None):
    """Build the ordering that puts the amounts nearest a magnitude first

    Amounts are not comparable across currencies, so a transaction in another currency sorts after every
    one in the requested currency. An exact match has a distance of zero, so it comes first

    Args:
        nearest_amount: Optional amount magnitude in minor units and its currency

    Returns:
        SQLAlchemy ordering expressions, empty when no amount is given
    """
    if nearest_amount is None:
        return ()
    magnitude, currency = nearest_amount
    return (
        sa.case((Transaction.currency == currency, 0), else_=1),
        sa.case((Transaction.currency == currency, sa.func.abs(sa.func.abs(Transaction.amount) - magnitude)), else_=0),
    )


def _date_sort_order(sort_order: SortOrder, tag_names):
    """Build deterministic ordering for default date sorting

    Args:
        sort_order: Sort direction, either ``asc`` or ``desc``
        tag_names: SQL expression containing aggregated tag names for the row

    Returns:
        SQLAlchemy ordering expressions for date sorting and stable pagination
    """
    date_order = Transaction.dt.desc() if sort_order == "desc" else Transaction.dt.asc()
    created_order = Transaction.created_at.desc() if sort_order == "desc" else Transaction.created_at.asc()

    # These tie-breakers keep pagination stable when many transactions share the same date
    return (
        date_order,
        created_order,
        Transaction.amount.asc(),
        sa.func.lower(Category.name).asc(),
        sa.func.lower(sa.func.coalesce(Merchant.name, "")).asc(),
        sa.func.lower(sa.func.coalesce(Transaction.notes, "")).asc(),
        sa.func.coalesce(tag_names, "").asc(),
        Transaction.id,
    )
