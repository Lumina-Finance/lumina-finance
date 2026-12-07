"""Recent activity dashboard widget service"""

import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.dashboard import DASHBOARD_RECENT_TRANSACTIONS_LIMIT
from app.models.transaction import BALANCE_TRANSACTION, Transaction
from app.schemas.transaction import TransactionResponse
from app.services.bank_sync.sources import build_bank_sources, with_bank_records
from app.services.transactions.links import get_transaction_links_batch
from app.services.transactions.response_helpers import (
    build_transaction_response,
    get_merchant_names_batch,
    get_tag_ids_batch,
    get_tags_batch,
)
from app.services.transactions.splits import load_parts


async def get_recent_transactions(
    db: AsyncSession,
    account_ids: list[uuid.UUID],
    window_days: int,
    now: datetime,
) -> list[TransactionResponse]:
    """Return dashboard recent transaction responses inside the requested window

    Args:
        db: Active database session
        account_ids: Account IDs included in the dashboard scope
        window_days: Number of days to include before ``now``
        now: Viewer-local timestamp used to derive the window start

    Returns:
        Recent transaction responses ordered by newest transaction date first
    """
    if not account_ids:
        return []

    window_start = now.date() - timedelta(days=window_days)

    # Fetch newest transactions in the readable-account scope for the dashboard activity list
    rows = (
        await db.execute(
            with_bank_records(
                select(Transaction)
                .where(
                    Transaction.account_id.in_(account_ids),
                    BALANCE_TRANSACTION,
                    Transaction.dt >= window_start,
                )
                .order_by(Transaction.dt.desc(), Transaction.id)
                .limit(DASHBOARD_RECENT_TRANSACTIONS_LIMIT)
            ),
        )
    ).all()
    transactions = [transaction for transaction, _ in rows]

    # A split transaction carries its parts, as it does in the transactions list, so the widget names
    # the split the way the list does
    parts_by_split_id = await load_parts(db, [transaction.id for transaction in transactions if transaction.is_split])
    every_row = [*transactions, *(part for parts in parts_by_split_id.values() for part in parts)]

    # Batch-load related response data so recent activity does not issue per-row queries
    tag_ids_by_transaction_id = await get_tag_ids_batch(db, [transaction.id for transaction in every_row])
    tag_summaries_by_transaction_id = await get_tags_batch(db, [transaction.id for transaction in every_row])
    merchant_names_by_id = await get_merchant_names_batch(db, [transaction.merchant_id for transaction in every_row])
    original_by_refund, refunds_by_original = await get_transaction_links_batch(
        db,
        [transaction.id for transaction in every_row],
    )
    bank_sources_by_transaction_id = await build_bank_sources(db, rows)

    def response(transaction: Transaction) -> TransactionResponse:
        built = build_transaction_response(
            transaction,
            tag_ids_by_transaction_id[transaction.id],
            merchant_names_by_id.get(transaction.merchant_id) if transaction.merchant_id else None,
            tag_summaries_by_transaction_id[transaction.id],
            refund_of_transaction_id=original_by_refund.get(transaction.id),
            refund_transaction_ids=refunds_by_original.get(transaction.id),
            bank_source=bank_sources_by_transaction_id.get(transaction.id),
        )
        if transaction.is_split:
            built.parts = [response(part) for part in parts_by_split_id.get(transaction.id, [])]
        return built

    return [response(transaction) for transaction in transactions]
