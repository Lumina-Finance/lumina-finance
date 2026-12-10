"""Transaction listing query builders"""

import uuid
from collections.abc import Callable, Sequence
from datetime import date
from typing import Literal

import sqlalchemy as sa
from sqlalchemy import ColumnElement, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import MappedColumn, aliased

from app.models.category import Category
from app.models.merchant import Merchant
from app.models.tag import Tag, TransactionTag
from app.models.transaction import BALANCE_TRANSACTION, COUNTED_TRANSACTION, Transaction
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

# A condition built for whichever row it is given: the listed transaction, or one of its parts under a
# name of its own
RowMatch = Callable[[type[Transaction]], ColumnElement[bool]]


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
    parts_in_place: bool = False,
):
    """Build the SQL query for a filtered transaction page

    A split transaction is listed once, and its category, merchant, tag, amount and search filters match
    through its parts, whose responses the caller loads into it. With ``parts_in_place`` the parts are
    listed as rows of their own instead, and the split transaction isn't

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
        parts_in_place: Whether to list a split transaction's parts as rows in its place

    Returns:
        A SQLAlchemy selectable for the requested transactions
    """
    accessible_account_ids_query = accessible_account_ids_subquery(user_id)

    # The list holds a split transaction with its parts inside it, and a list of single rows, such as an
    # export, holds the parts in its place
    row_scope = COUNTED_TRANSACTION if parts_in_place else BALANCE_TRANSACTION
    transaction_query = select(Transaction).where(Transaction.account_id.in_(accessible_account_ids_query), row_scope, *extra_conditions)

    # A part shares its split transaction's account, currency and date, so these filter the row itself.
    # Each multi-value filter keeps a transaction when its field matches any of the selected values
    for column, values in ((Transaction.account_id, account_ids), (Transaction.currency, currencies)):
        if values:
            transaction_query = transaction_query.where(column.in_(values))
    if from_date is not None:
        transaction_query = transaction_query.where(Transaction.dt >= from_date)
    if to_date is not None:
        transaction_query = transaction_query.where(Transaction.dt <= to_date)

    # Amounts are stored in each transaction's own currency minor units and are not comparable across
    # currencies, so the range is matched as a magnitude within the single requested currency
    if min_amount is not None or max_amount is not None:
        transaction_query = transaction_query.where(Transaction.currency == amount_currency)

    # A split transaction is found by what its parts carry. One part has to match the category, merchant
    # and tags together, since the split transaction's own copy of the first part's would match a filter
    # the parts don't. Its own amount and notes still find it, since the bank shows that amount
    part_matches = (
        (_carries(category_ids, merchant_ids, tag_ids, tag_match), False),
        (_amount_within(min_amount, max_amount), True),
        (_mentions(search_text), True),
    )
    for matches, split_matches_itself in part_matches:
        if matches is not None:
            transaction_query = transaction_query.where(
                matches(Transaction) if parts_in_place else _through_parts(matches, split_matches_itself=split_matches_itself)
            )

    if sort_by == "dt":
        # Date sorting includes related names as tie-breakers, so it needs the category and merchant joins
        transaction_query = transaction_query.join(Category, Category.id == Transaction.category_id).outerjoin(
            Merchant, Transaction.merchant_id == Merchant.id
        )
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


def _through_parts(matches: RowMatch, *, split_matches_itself: bool) -> ColumnElement[bool]:
    """Build the condition a listed row meets when it matches, or for a split transaction when one of its parts does

    Args:
        matches: The condition, built for whichever row it is given
        split_matches_itself: Whether a split transaction's own values may match as well as its parts'

    Returns:
        A SQLAlchemy condition on the transaction
    """
    part = aliased(Transaction)
    by_part = Transaction.is_split & sa.exists().where(part.split_parent_id == Transaction.id, matches(part))
    by_itself = matches(Transaction) if split_matches_itself else ~Transaction.is_split & matches(Transaction)
    return by_itself | by_part


def _carries(
    category_ids: list[uuid.UUID] | None,
    merchant_ids: list[uuid.UUID] | None,
    tag_ids: list[uuid.UUID] | None,
    tag_match: TagMatch,
) -> RowMatch | None:
    """Build the condition a row meets when it has one of the selected categories, merchants and the selected tags

    Args:
        category_ids: Optional categories to keep, matching any selected category
        merchant_ids: Optional merchants to keep, matching any selected merchant
        tag_ids: Optional tags to filter by, combined per ``tag_match``
        tag_match: ``all`` to require every selected tag, ``any`` to require at least one

    Returns:
        The condition, or None when no category, merchant or tag is selected
    """
    if not (category_ids or merchant_ids or tag_ids):
        return None

    def matches(row: type[Transaction]) -> ColumnElement[bool]:
        conditions: list[ColumnElement[bool]] = []
        if category_ids:
            conditions.append(row.category_id.in_(category_ids))
        if merchant_ids:
            conditions.append(row.merchant_id.in_(merchant_ids))
        if tag_ids:
            conditions.append(_has_tags(row, tag_ids, tag_match))
        return sa.and_(*conditions)

    return matches


def _amount_within(min_amount: int | None, max_amount: int | None) -> RowMatch | None:
    """Build the condition a row meets when its amount's magnitude is within the bounds

    Args:
        min_amount: Optional inclusive lower bound on the magnitude in minor units
        max_amount: Optional inclusive upper bound on the magnitude in minor units

    Returns:
        The condition, or None when neither bound is set
    """
    if min_amount is None and max_amount is None:
        return None

    def matches(row: type[Transaction]) -> ColumnElement[bool]:
        conditions: list[ColumnElement[bool]] = []
        if min_amount is not None:
            conditions.append(sa.func.abs(row.amount) >= min_amount)
        if max_amount is not None:
            conditions.append(sa.func.abs(row.amount) <= max_amount)
        return sa.and_(*conditions)

    return matches


def _mentions(search_text: str | None) -> RowMatch | None:
    """Build the condition a row meets when its notes or its merchant's name hold the search text

    Args:
        search_text: Optional text to find

    Returns:
        The condition, or None without search text
    """
    if search_text is None:
        return None
    search_pattern = f"%{_escape_like(search_text)}%"

    def matches(row: type[Transaction]) -> ColumnElement[bool]:
        # A merchant of its own, so date sorting's join to the row's merchant isn't taken for this one
        merchant = aliased(Merchant)
        named = sa.exists().where(merchant.id == row.merchant_id, merchant.name.ilike(search_pattern))
        return row.notes.ilike(search_pattern) | named

    return matches


def _has_tags(row: type[Transaction], tag_ids: list[uuid.UUID], tag_match: TagMatch) -> ColumnElement[bool]:
    """Build the condition a transaction meets when it carries the selected tags

    The tag links are looked up by each transaction's own id, so their read rule is checked only for
    the user's transactions, never every user's links to the selected tags

    Args:
        row: The transaction, or a part under a name of its own
        tag_ids: Selected tag identifiers to match against
        tag_match: ``all`` to require every selected tag, ``any`` to require at least one

    Returns:
        A SQLAlchemy condition on the transaction
    """
    own_selected_links = (TransactionTag.transaction_id == row.id) & TransactionTag.tag_id.in_(tag_ids)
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
