"""Account deletion helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, AccountPermission
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.services.accounts.access import get_own_personal_account
from app.services.cache_state import mark_group_cache_changed, mark_user_cache_changed

_NOT_OWN_ACCOUNT_DETAIL = "Only an account's owner can delete it"

_DEADLOCK_SQLSTATE = "40P01"

# The delete locks in the order the other ledger writers do, and the import undo takes the change marker
# last as they do. A writer locking in another order could still get the delete picked to break a
# deadlock, and that writer has given way by the time the delete runs again
_DELETE_ATTEMPTS = 2

# Every transaction the delete removes or the commit's foreign key check reads, in id order, without
# sending the ids back
_LOCK_ACCOUNT_TRANSACTIONS = text("""
    SELECT count(*) FROM (
        SELECT 1 FROM transactions
        WHERE account_id = :account_id OR counterparty_account_id = :account_id
        ORDER BY id
        FOR UPDATE
    ) AS locked
""")


async def delete_account_for_user(
    db: AsyncSession,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
) -> None:
    """Delete one of the user's own accounts

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        user_id: Authenticated user identifier

    Raises:
        HTTPException: User does not own the account, the account is already gone, or transfers elsewhere
            record this account
    """
    for attempt in range(1, _DELETE_ATTEMPTS + 1):
        try:
            await _delete_account(db, account_id, user_id)
            return
        except DBAPIError as exc:
            if attempt == _DELETE_ATTEMPTS or getattr(exc.orig, "sqlstate", None) != _DEADLOCK_SQLSTATE:
                raise
            await db.rollback()


async def _delete_account(db: AsyncSession, account_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Delete an account in one database transaction, the work of one attempt

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        user_id: Authenticated user identifier

    Raises:
        HTTPException: User does not own the account, the account is already gone, or transfers elsewhere
            record this account
        DBAPIError: The database picked this delete to break a deadlock
    """
    account = await get_own_personal_account(db, account_id, user_id, not_own_detail=_NOT_OWN_ACCOUNT_DETAIL)

    # Take the account's locks in the order its other writers do, so the delete only ever waits for
    # them and never holds what they wait for: a change to a transaction locks that row first, and
    # a new transaction or account change locks the account. The cache is marked last, as they do
    await db.execute(_LOCK_ACCOUNT_TRANSACTIONS, {"account_id": account_id})
    locked = await db.execute(select(Account.id).where(Account.id == account_id).with_for_update())
    if locked.scalar_one_or_none() is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")

    # Tag assignments hold their transactions with a foreign key that does not cascade, so they go first,
    # as a single transaction delete takes them
    await db.execute(
        delete(TransactionTag).where(
            TransactionTag.transaction_id.in_(select(Transaction.id).where(Transaction.account_id == account_id)),
        ),
    )

    # The delete takes the account's permissions with it, so the groups to tell are read first. The lock
    # above keeps anyone from sharing the account through another group meanwhile
    group_ids = set(await db.scalars(select(AccountPermission.group_id).where(AccountPermission.account_id == account_id)))
    await db.delete(account)
    await db.flush()
    await mark_user_cache_changed(db, user_id)
    for group_id in sorted(group_ids):
        await mark_group_cache_changed(db, group_id)

    # Transfers in other accounts record this one as their counterparty, and the restricting foreign
    # key rejects the delete rather than letting those rows lose what they recorded. Transactions
    # inside this account cascade away with it and never reach here
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This account is recorded as the counterparty of transfers in other accounts",
        ) from e
