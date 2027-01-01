"""Writing every import's resolved rows as transactions, with the merchants and tags they need"""

import uuid
from dataclasses import dataclass
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.base import TransferCounterpartyScope
from app.models.category import Category
from app.models.merchant import Merchant
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction
from app.schemas.import_run import TransactionImportMerchantMapping, TransactionImportTagMapping
from app.services.allowance.require import require_stored_transactions
from app.services.importers.shared.lookups import ImportLookups
from app.services.importers.shared.merchants import (
    create_missing_import_merchants,
    get_import_merchant,
    get_stamped_merchants,
)
from app.services.importers.shared.stats import ImportStats
from app.services.importers.shared.tags import create_missing_import_tags, get_import_row_tags

# Transactions sent per flush. A whole import is one transaction, so flushing per row would be one
# round trip per row, and flushing once at the end would hold every row of a large file in the
# session before any of it moves. Preparing a chunk holds up every request the app is answering, so
# it stays well under the 1000 rows SQLAlchemy would still send as one insert
IMPORT_WRITE_CHUNK = 250


@dataclass(frozen=True)
class ImportedTransaction:
    """One import row already resolved to the transaction it writes

    Attributes:
        account: Account the transaction is written to
        dt: Transaction date
        amount: Signed amount in account-currency minor units
        category: Category applied to the transaction
        merchant_name: Merchant name as the file states it, or None where it states none
        notes: Notes written on the transaction
        tag_names: Tag names as the file states them, blanks and repeats included
        counterparty_account_id: Account at the other end of a transfer, if the row names one
        counterparty_account_scope: Where the other end sits, or None for a category that records neither
        bank_transaction_hash: Hash of the bank account and the bank's ID for the transaction, or None
            where the file states no ID
        rule_merchant: Merchant an import rule sets, which is the row's merchant in place of what the
            file's merchant name resolves to, or None where no rule sets one
        rule_tags: Tags import rules add beside the ones the file names, each once however many rules
            or file tags give it. Empty where no rule adds any
    """

    account: Account
    dt: date
    amount: int
    category: Category
    merchant_name: str | None
    notes: str | None
    tag_names: list[str]
    counterparty_account_id: uuid.UUID | None
    counterparty_account_scope: TransferCounterpartyScope | None
    bank_transaction_hash: str | None = None
    rule_merchant: Merchant | None = None
    rule_tags: tuple[Tag, ...] = ()


async def write_imported_transactions(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    import_run_id: uuid.UUID,
    transactions: list[ImportedTransaction],
    merchant_mappings: list[TransactionImportMerchantMapping],
    tag_mappings: list[TransactionImportTagMapping],
    import_lookups: ImportLookups,
    stats: ImportStats,
) -> dict[uuid.UUID, date]:
    """Write resolved rows as transactions with their tags, leaving nothing unflushed

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        import_run_id: Run being committed, which every written transaction is stamped with so
            undoing the import can find them
        transactions: Resolved rows in file order
        merchant_mappings: The merchant names the user answered by hand, which may be none of them
        tag_mappings: The tag names the user answered by hand, which may be none of them
        import_lookups: Lookup maps the rows were resolved from, extended with created merchants and tags
        stats: Import summary counters updated during the import

    Returns:
        Earliest imported transaction date by affected account ID, in the order the rows first
        reach each account

    Raises:
        HTTPException: Raised with 403 when the installed allowance check refuses the rows, 422 when
            a merchant or tag answer or name cannot be used or a tag name is too long, and 500 when
            the shared merchants are not seeded
    """
    first_import_date_by_account_id: dict[uuid.UUID, date] = {}
    stamped_merchants = get_stamped_merchants(import_lookups.merchants)

    # Everything the import introduces is created before the rows are walked, in inserts of
    # INSERT_BATCH_SIZE new merchants or tags each rather than one insert per row that first mentions
    # it. A failure further down takes the whole commit with it, so nothing survives having been
    # created here
    # A row a rule gave a merchant takes it in place of its name, so the name is neither asked about
    # nor matched or created, unless another row carrying it takes no rule's merchant
    await create_missing_import_merchants(
        db,
        user_id,
        (transaction.merchant_name for transaction in transactions if transaction.rule_merchant is None),
        merchant_mappings,
        import_lookups.merchants,
        stats,
    )
    await create_missing_import_tags(
        db,
        user_id,
        (tag_name for transaction in transactions for tag_name in transaction.tag_names),
        tag_mappings,
        import_lookups.tags,
        stats,
    )

    # Asked once for the rows this write adds, after the file's own mistakes have answered, so a row
    # left out as already in its account takes no room and a file that would pass the ceiling saves
    # nothing at all, the merchants and tags above rolled back with the rest
    await require_stored_transactions(db, user_id, (transaction.account.owner_id for transaction in transactions))

    for chunk_start in range(0, len(transactions), IMPORT_WRITE_CHUNK):
        pending: list[tuple[Transaction, list[Tag]]] = []

        for imported in transactions[chunk_start : chunk_start + IMPORT_WRITE_CHUNK]:
            # Every transaction carries a merchant, so a row stating no merchant, such as a transfer leg
            # or a balance adjustment, is stamped with the shared one for its kind
            merchant = (
                imported.rule_merchant
                or get_import_merchant(imported.merchant_name, import_lookups.merchants, stats)
                or stamped_merchants.get_for_category(imported.category)
            )
            tags = get_import_row_tags(imported.tag_names, import_lookups.tags, stats)

            # A rule's tags join the file's, and a tag both give lands once
            if imported.rule_tags:
                file_tag_ids = {tag.id for tag in tags}
                tags.extend(tag for tag in imported.rule_tags if tag.id not in file_tag_ids)
            pending.append(
                (
                    Transaction(
                        created_by_user_id=user_id,
                        account_id=imported.account.id,
                        dt=imported.dt,
                        merchant_id=merchant.id,
                        category_id=imported.category.id,
                        amount=imported.amount,
                        currency=imported.account.currency,
                        fx_rate=None,
                        notes=imported.notes,
                        counterparty_account_id=imported.counterparty_account_id,
                        counterparty_account_scope=imported.counterparty_account_scope,
                        import_run_id=import_run_id,
                        bank_transaction_hash=imported.bank_transaction_hash,
                    ),
                    tags,
                )
            )

            current_first = first_import_date_by_account_id.get(imported.account.id)
            first_import_date_by_account_id[imported.account.id] = imported.dt if current_first is None else min(current_first, imported.dt)

        # One flush per chunk assigns ids to the whole chunk, so its tag links are added without a
        # round trip per transaction and go out with the next flush
        db.add_all([transaction for transaction, _ in pending])
        await db.flush()
        for transaction, tags in pending:
            for tag in tags:
                db.add(TransactionTag(transaction_id=transaction.id, tag_id=tag.id))

    await db.flush()
    return first_import_date_by_account_id
