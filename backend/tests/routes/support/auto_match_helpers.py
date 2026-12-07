"""Shared test builders for auto-match: the accepted bank transactions a person has filed, for a waiting item to be matched against"""

import uuid
from dataclasses import dataclass

from app.models.account import Account
from app.models.tag import TransactionTag
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _build_bank_transaction, _build_ledger_transaction


@dataclass(frozen=True)
class FiledRow:
    """One accepted bank transaction: what the bank said and how the ledger files it now

    Attributes:
        description: The bank's text
        merchant_id: The merchant the ledger transaction holds, or None for one with no merchant
        category_id: The category the ledger transaction holds
        tag_ids: The tags the ledger transaction holds
        amount: The bank's signed amount in minor units, also the ledger's
        account_id: The account it is in, or None for the first account given
    """

    description: str
    merchant_id: str | None
    category_id: str
    tag_ids: tuple[str, ...] = ()
    amount: int = -1250
    account_id: str | None = None


async def commit_filed_rows(user_id: uuid.UUID, default_account_id: str, rows: list[FiledRow]) -> list[uuid.UUID]:
    """Commit each row as an accepted bank transaction with its ledger transaction, as the user's review decisions leave them

    Returns:
        The ledger transactions' ids, in the order given
    """
    async with TestSession() as session:
        accounts: dict[str, Account] = {}
        ledger_ids = []
        for row in rows:
            account_id = row.account_id or default_account_id
            if account_id not in accounts:
                accounts[account_id] = await session.get_one(Account, uuid.UUID(account_id))
            account = accounts[account_id]
            transaction = _build_ledger_transaction(account, uuid.UUID(row.category_id), row.amount)
            transaction.merchant_id = uuid.UUID(row.merchant_id) if row.merchant_id else None

            # A group account has no owner of its own, so the user the rows are filed for owns them
            transaction.created_by_user_id = user_id
            session.add(transaction)
            await session.flush()
            session.add_all(TransactionTag(transaction_id=transaction.id, tag_id=uuid.UUID(tag_id)) for tag_id in row.tag_ids)
            record = _build_bank_transaction(account, f"TRN-filed-{uuid.uuid4()}", amount=row.amount, transaction=transaction)
            record.description = row.description
            record.owner_id = user_id
            session.add(record)
            ledger_ids.append(transaction.id)
        await session.commit()
    return ledger_ids
