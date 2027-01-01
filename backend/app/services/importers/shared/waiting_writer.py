"""Writing an import's rows as items waiting for review, for a user who applies their rules themselves"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition, ReviewItemSource
from app.models.base import TransferCounterpartyScope
from app.models.category import Category
from app.schemas.import_run import TransactionImportMerchantMapping, TransactionImportTagMapping
from app.services.importers.shared.lookups import ImportLookups
from app.services.importers.shared.merchants import create_missing_import_merchants, get_import_merchant
from app.services.importers.shared.stats import ImportStats
from app.services.importers.shared.tags import create_missing_import_tags, get_import_row_tags

# Rows sent per flush, for the reason a ledger import flushes in chunks
WAITING_WRITE_CHUNK = 250

# What a row's review item says it came from, by the file the import read
FILE_KIND_CSV = "csv"
FILE_KIND_STATEMENT = "statement"


@dataclass(frozen=True)
class WaitingRow:
    """One import row resolved to the item it waits as

    Attributes:
        account: Account the item is in
        dt: Date the file gives the row
        amount: Signed amount in account-currency minor units
        category: Category the file's own category answered to, or None where the user chose to pick it
            in review
        merchant_name: Merchant name as the file states it, or None where it states none
        notes: The file's note, or None where it states none
        tag_names: Tag names as the file states them, blanks and repeats included
        counterparty_account_id: Account at the other end of a transfer, if the row names one
        counterparty_account_scope: Where the other end sits, or None where the row records neither
        bank_transaction_hash: Hash of the bank account and the bank's ID for the transaction, or None
            where the file states no ID
    """

    account: Account
    dt: date
    amount: int
    category: Category | None
    merchant_name: str | None
    notes: str | None
    tag_names: list[str]
    counterparty_account_id: uuid.UUID | None
    counterparty_account_scope: TransferCounterpartyScope | None
    bank_transaction_hash: str | None = None


def refuse_rows_outside_personal_accounts(user_id: uuid.UUID, rows: list[WaitingRow]) -> None:
    """Refuse a row waiting in an account the user does not own themselves

    Only a user's own accounts have review items, so an account shared with them takes imported rows
    straight into its ledger and cannot hold one for review

    Args:
        user_id: Identifier for the user running the import
        rows: Resolved rows in file order

    Raises:
        HTTPException: Raised with 422 naming the first account that is someone else's
    """
    for row in rows:
        if row.account.owner_id != user_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{row.account.name} belongs to someone else, so its rows can't wait for review",
            )


async def write_waiting_rows(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    import_run_id: uuid.UUID,
    file_kind: str,
    rows: list[WaitingRow],
    merchant_mappings: list[TransactionImportMerchantMapping],
    tag_mappings: list[TransactionImportTagMapping],
    import_lookups: ImportLookups,
    stats: ImportStats,
) -> dict[uuid.UUID, date]:
    """Write resolved rows as items waiting for review, with only the values the file gives them

    The merchants and tags the file names are settled the way a ledger import settles them, so the
    values an item holds are ones that exist, and no rule is applied

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        import_run_id: Run being committed, which every item is stamped with so undoing the import
            can find them
        file_kind: What the review item says it came from, csv or statement
        rows: Resolved rows in file order
        merchant_mappings: The merchant names the user answered by hand, which may be none of them
        tag_mappings: The tag names the user answered by hand, which may be none of them
        import_lookups: Lookup maps the rows were resolved from, extended with created merchants and tags
        stats: Import summary counters updated during the import

    Returns:
        Earliest date by account ID of the items written, in the order the rows first reach each account

    Raises:
        HTTPException: Raised with 422 when a row is for an account that is not the user's own
    """
    refuse_rows_outside_personal_accounts(user_id, rows)
    await create_missing_import_merchants(
        db,
        user_id,
        (row.merchant_name for row in rows),
        merchant_mappings,
        import_lookups.merchants,
        stats,
    )
    await create_missing_import_tags(
        db,
        user_id,
        (tag_name for row in rows for tag_name in row.tag_names),
        tag_mappings,
        import_lookups.tags,
        stats,
    )

    first_date_by_account_id: dict[uuid.UUID, date] = {}
    observed_at = datetime.now(UTC)
    for chunk_start in range(0, len(rows), WAITING_WRITE_CHUNK):
        items: list[BankTransaction] = []
        for row in rows[chunk_start : chunk_start + WAITING_WRITE_CHUNK]:
            merchant = get_import_merchant(row.merchant_name, import_lookups.merchants, stats)
            tags = get_import_row_tags(row.tag_names, import_lookups.tags, stats)
            file_values: dict[str, Any] = {"kind": file_kind}
            if merchant is not None:
                file_values["merchant_id"] = str(merchant.id)
            if row.category is not None:
                file_values["category_id"] = str(row.category.id)
            if tags:
                file_values["tag_ids"] = [str(tag.id) for tag in tags]
            if row.counterparty_account_id is not None:
                file_values["counterparty_account_id"] = str(row.counterparty_account_id)
            if row.counterparty_account_scope is not None:
                file_values["counterparty_account_scope"] = row.counterparty_account_scope.value

            # The merchant text is what a rule matches on, so it stays as the file wrote it even when the
            # file's merchant answered to one that exists. The same text is the row's merchant too, so the
            # review list's filing card shows it where it shows a bank's merchant
            items.append(
                BankTransaction(
                    owner_id=user_id,
                    account_id=row.account.id,
                    source=ReviewItemSource.FILE,
                    disposition=BankTransactionDisposition.AWAITING_REVIEW,
                    import_run_id=import_run_id,
                    bank_transaction_hash=row.bank_transaction_hash,
                    file_values=file_values,
                    observed_date=row.dt,
                    observed_amount=row.amount,
                    description=row.merchant_name or "",
                    merchant=row.merchant_name or None,
                    note=row.notes,
                    observed_at=observed_at,
                )
            )
            current_first = first_date_by_account_id.get(row.account.id)
            first_date_by_account_id[row.account.id] = row.dt if current_first is None else min(current_first, row.dt)
        db.add_all(items)
        await db.flush()
    return first_date_by_account_id
