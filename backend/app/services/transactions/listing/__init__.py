"""Transaction listing service"""

import uuid
from collections.abc import Sequence
from datetime import date

from sqlalchemy import ColumnElement
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.transaction import Transaction
from app.models.user import User
from app.schemas.transaction import TransactionResponse
from app.services.bank_sync.sources import build_bank_sources, with_bank_records
from app.services.transactions.links import get_transaction_links_batch
from app.services.transactions.listing.amounts import get_transaction_listing_converted_amounts
from app.services.transactions.listing.queries import SortOrder, TagMatch, TransactionSortField, build_transaction_listing_query
from app.services.transactions.listing.validation import validate_transaction_listing_filters
from app.services.transactions.response_helpers import (
    build_transaction_response,
    get_merchant_names_batch,
    get_tag_ids_batch,
    get_tags_batch,
)
from app.services.transactions.splits import load_parts


async def list_transaction_responses(
    db: AsyncSession,
    user: User,
    *,
    account_ids: list[uuid.UUID] | None = None,
    category_ids: list[uuid.UUID] | None = None,
    merchant_ids: list[uuid.UUID] | None = None,
    currencies: list[str] | None = None,
    tag_ids: list[uuid.UUID] | None = None,
    tag_match: TagMatch = "all",
    min_amount: int | None = None,
    max_amount: int | None = None,
    amount_currency: str | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    search_text: str | None = None,
    sort_by: TransactionSortField = "dt",
    sort_order: SortOrder = "desc",
    limit: int = 15,
    offset: int = 0,
    extra_conditions: Sequence[ColumnElement[bool]] = (),
    leading_order: Sequence[ColumnElement] = (),
    nearest_amount: tuple[int, str] | None = None,
    parts_in_place: bool = False,
) -> list[TransactionResponse]:
    """Return paginated transaction responses with sorting and filtering

    The service builds a transaction query limited to readable accounts, batch-loads
    related response data, and converts each transaction into account and user
    base-currency amounts without issuing per-transaction lookup queries

    Args:
        db: Active database session
        user: Authenticated user requesting the transaction list
        account_ids: Optional accounts to keep within the user's accessible accounts
        category_ids: Optional categories to keep
        merchant_ids: Optional merchants to keep
        currencies: Optional transaction currencies to keep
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
        limit: Maximum number of transactions to return
        offset: Number of transactions to skip before returning rows
        extra_conditions: Further conditions every row must meet
        leading_order: Ordering that date sorting applies before the nearest amount, such as how likely a
            match each row is
        nearest_amount: Optional amount magnitude in minor units and its currency, which date sorting puts
            first: an exact match, then the nearest amounts, then other currencies
        parts_in_place: Whether to list a split transaction's parts as rows in its place, rather than
            once with its parts inside it

    Returns:
        Transaction responses enriched with tag summaries, merchant names, bank
        sources, account/base-currency converted amounts and a split transaction's parts

    Raises:
        HTTPException: Raised with 422 for a reversed date or amount range, or an amount range
            missing its currency
    """
    validate_transaction_listing_filters(
        min_amount=min_amount,
        max_amount=max_amount,
        amount_currency=amount_currency,
        from_date=from_date,
        to_date=to_date,
    )

    transaction_query = build_transaction_listing_query(
        user_id=user.id,
        account_ids=account_ids,
        category_ids=category_ids,
        merchant_ids=merchant_ids,
        currencies=currencies,
        tag_ids=tag_ids,
        tag_match=tag_match,
        min_amount=min_amount,
        max_amount=max_amount,
        amount_currency=amount_currency,
        from_date=from_date,
        to_date=to_date,
        search_text=search_text,
        sort_by=sort_by,
        sort_order=sort_order,
        limit=limit,
        offset=offset,
        extra_conditions=extra_conditions,
        leading_order=leading_order,
        nearest_amount=nearest_amount,
        parts_in_place=parts_in_place,
    )

    # Fetch one transaction page inside the user's readable account scope and requested filters
    rows = (await db.execute(with_bank_records(transaction_query))).all()
    transactions = [transaction for transaction, _ in rows]

    # A split transaction on the page carries its parts. They load with the page
    parts_by_split_id = await load_parts(db, [transaction.id for transaction in transactions if transaction.is_split])
    every_row = [*transactions, *(part for parts in parts_by_split_id.values() for part in parts)]
    row_ids = [row.id for row in every_row]

    # Batch-load related response data so response assembly does not issue per-row queries
    tag_ids_by_transaction_id = await get_tag_ids_batch(db, row_ids)
    tag_summaries_by_transaction_id = await get_tags_batch(db, row_ids)
    merchant_names_by_id = await get_merchant_names_batch(db, [row.merchant_id for row in every_row])
    original_by_refund, refunds_by_original = await get_transaction_links_batch(db, row_ids)
    bank_sources_by_transaction_id = await build_bank_sources(db, rows)

    (
        account_amounts_by_transaction_id,
        base_amounts_by_transaction_id,
        withheld_reasons_by_transaction_id,
    ) = await get_transaction_listing_converted_amounts(
        db,
        every_row,
        base_currency=user.base_currency,
    )

    def response(transaction: Transaction) -> TransactionResponse:
        built = build_transaction_response(
            transaction,
            tag_ids_by_transaction_id[transaction.id],
            merchant_names_by_id.get(transaction.merchant_id) if transaction.merchant_id else None,
            tag_summaries_by_transaction_id[transaction.id],
            account_amount=account_amounts_by_transaction_id[transaction.id],
            base_currency_amount=base_amounts_by_transaction_id[transaction.id],
            withheld_reason=withheld_reasons_by_transaction_id.get(transaction.id),
            refund_of_transaction_id=original_by_refund.get(transaction.id),
            refund_transaction_ids=refunds_by_original.get(transaction.id),
            bank_source=bank_sources_by_transaction_id.get(transaction.id),
        )
        built.parts = [response(part) for part in parts_by_split_id.get(transaction.id, [])]
        return built

    return [response(transaction) for transaction in transactions]
