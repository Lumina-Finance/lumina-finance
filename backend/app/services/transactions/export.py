"""Transaction CSV export service"""

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime

from fastapi import HTTPException, status
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.export_ceiling_hook import get_csv_export_ceiling
from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.models.user import User
from app.services.allowance.require import require_export
from app.services.csv_export import (
    EXPORT_CHUNK_SIZE,
    UTF8_BYTE_ORDER_MARK,
    count_rows,
    format_minor_units,
    neutralize_spreadsheet_formula,
    write_csv_rows,
)
from app.services.export_size import ExportTooLarge, find_latest_fitting_end
from app.services.fx.currency_exponent_helpers import get_currency_exponents
from app.services.transactions.access_helpers import accessible_account_ids_subquery
from app.services.transactions.listing.queries import TagMatch, build_transaction_listing_query
from app.services.transactions.listing.validation import validate_transaction_listing_filters
from app.services.transactions.response_helpers import get_merchant_names_batch, get_tags_batch
from app.utils.dates import resolve_timezone

EXPORT_COLUMNS = ("Date", "Merchant", "Category", "Account", "Tags", "Amount", "Currency", "Notes")


@dataclass(frozen=True)
class TransactionCsvExport:
    """A CSV file being produced, with the name the user's download should carry"""

    filename: str
    chunks: AsyncIterator[str]


async def export_transactions_csv(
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
) -> TransactionCsvExport:
    """Start a CSV of every transaction matching the list's filters, newest first

    The filters, the readable-account scope and the order are the list's own, with no page cap. The
    rows stream in chunks, so nothing but the first validation can fail before the response begins

    Args:
        db: Active database session, which must stay open and uncommitted while the chunks are read
        user: Authenticated user exporting transactions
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

    Returns:
        The download's filename and the CSV text in chunks

    Raises:
        HTTPException: Raised with 422 for a reversed date or amount range, an amount range missing
            its currency, or more matching rows than the install's export ceiling allows
    """
    validate_transaction_listing_filters(
        min_amount=min_amount,
        max_amount=max_amount,
        amount_currency=amount_currency,
        from_date=from_date,
        to_date=to_date,
    )

    def build_query(last_day: date | None) -> Select:
        return build_transaction_listing_query(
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
            to_date=last_day,
            search_text=search_text,
            sort_by="dt",
            sort_order="desc",
            limit=None,
            offset=None,
        )

    transaction_query = build_query(to_date)
    ceiling = get_csv_export_ceiling()
    if ceiling is not None:
        await _refuse_over_ceiling(db, transaction_query, build_query(None), ceiling)
    return await _start_export(db, user, transaction_query)


async def _refuse_over_ceiling(db: AsyncSession, matching_query: Select, from_start_query: Select, ceiling: int) -> None:
    """Refuse an export matching more rows than the ceiling, before any row is read

    Args:
        db: Active database session
        matching_query: The query of the rows the export would hold
        from_start_query: The same query with no end date, so the rows can be counted from the start to where they run out of room
        ceiling: The most rows one CSV export may carry

    Raises:
        HTTPException: Raised with 422, naming the latest end date that fits from the start
    """
    matching = matching_query.order_by(None).subquery()
    if (await db.scalar(select(func.count()).select_from(matching)) or 0) <= ceiling:
        return

    from_start = from_start_query.order_by(None).subquery()
    per_day = select(from_start.c.dt, func.count().label("rows")).group_by(from_start.c.dt).order_by(from_start.c.dt)
    result = await db.execute(per_day)
    raise ExportTooLarge(find_latest_fitting_end(((row.dt, row.rows) for row in result), ceiling))


async def export_selected_transactions_csv(
    db: AsyncSession,
    user: User,
    transaction_ids: list[uuid.UUID],
) -> TransactionCsvExport:
    """Start a CSV of exactly the chosen transactions, newest first

    Follows the bulk edit and delete: the ids must all be inside the caller's readable accounts, and
    one that is unknown or belongs to someone else refuses the whole request, so a file never looks
    complete while missing a row. The check runs before the response begins, as the rows then stream

    Args:
        db: Active database session, which must stay open and uncommitted while the chunks are read
        user: Authenticated user exporting transactions
        transaction_ids: Transactions to export, repeats allowed

    Returns:
        The download's filename and the CSV text in chunks

    Raises:
        HTTPException: Raised with 404 when any transaction is not found in the caller's accounts
    """
    requested_ids = list(dict.fromkeys(transaction_ids))
    readable_count = await db.scalar(
        select(func.count())
        .select_from(Transaction)
        .where(Transaction.id.in_(requested_ids), Transaction.account_id.in_(accessible_account_ids_subquery(user.id)))
    )
    if readable_count != len(requested_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{len(requested_ids) - (readable_count or 0)} of {len(requested_ids)} transactions were not found",
        )
    transaction_query = build_transaction_listing_query(
        user_id=user.id,
        account_ids=None,
        category_ids=None,
        merchant_ids=None,
        currencies=None,
        tag_ids=None,
        tag_match="all",
        min_amount=None,
        max_amount=None,
        amount_currency=None,
        from_date=None,
        to_date=None,
        search_text=None,
        sort_by="dt",
        sort_order="desc",
        limit=None,
        offset=None,
        extra_conditions=[Transaction.id.in_(requested_ids)],
    )
    return await _start_export(db, user, transaction_query)


async def _start_export(db: AsyncSession, user: User, transaction_query) -> TransactionCsvExport:
    """Ask the allowance check about the rows, then name the download after the user's today and stream them

    The rows are counted in the database and the check is asked before any row is read

    Raises:
        HTTPException: Raised with 403 and the check's sentence when it refuses the export
    """
    today = datetime.now(resolve_timezone(user.tz)).date()
    await require_export(user.id, AllowanceKind.CSV_EXPORT_ROWS, await count_rows(db, transaction_query))
    return TransactionCsvExport(
        filename=f"lumina-finance-transactions-{today.isoformat()}.csv",
        chunks=_stream_csv(db, transaction_query),
    )


async def _stream_csv(db: AsyncSession, transaction_query) -> AsyncIterator[str]:
    """Yield the header and then the rows of one query as CSV text, one chunk at a time

    The generator only reads: a commit or rollback would end the transaction that carries the user's
    row-level security identity and the open cursor. A failure part way propagates, so the
    connection is cut and the download fails instead of ending as a file that looks complete
    """
    yield UTF8_BYTE_ORDER_MARK + write_csv_rows([EXPORT_COLUMNS])

    # One server-side cursor keeps every chunk on the same snapshot of the matching rows
    result = await db.stream_scalars(transaction_query.execution_options(yield_per=EXPORT_CHUNK_SIZE))
    async for transactions in result.partitions():
        yield write_csv_rows(await _build_rows(db, transactions))

        # The session would otherwise hold every exported row until the response ends
        for transaction in transactions:
            db.expunge(transaction)


async def _build_rows(db: AsyncSession, transactions: list[Transaction]) -> list[list[str]]:
    """Look up the names one chunk of transactions needs and lay each out as a CSV row"""
    transaction_ids = [transaction.id for transaction in transactions]
    merchant_names = await get_merchant_names_batch(db, [transaction.merchant_id for transaction in transactions])
    tags_by_transaction_id = await get_tags_batch(db, transaction_ids)
    category_names = await _get_names(db, Category, {transaction.category_id for transaction in transactions})
    account_names = await _get_names(db, Account, {transaction.account_id for transaction in transactions})
    exponents = await get_currency_exponents(db, {transaction.currency for transaction in transactions})

    return [
        [
            transaction.dt.isoformat(),
            neutralize_spreadsheet_formula(merchant_names.get(transaction.merchant_id, "")),
            neutralize_spreadsheet_formula(category_names[transaction.category_id]),
            neutralize_spreadsheet_formula(account_names[transaction.account_id]),
            neutralize_spreadsheet_formula(", ".join(tag.name for tag in tags_by_transaction_id[transaction.id])),
            format_minor_units(transaction.amount, exponents[transaction.currency]),
            transaction.currency,
            neutralize_spreadsheet_formula(transaction.notes or ""),
        ]
        for transaction in transactions
    ]


async def _get_names(db: AsyncSession, model: type[Category] | type[Account], ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    """Return display names keyed by identifier for the categories or accounts one chunk references"""
    result = await db.execute(select(model.id, model.name).where(model.id.in_(ids)))
    return {row.id: row.name for row in result.all()}
