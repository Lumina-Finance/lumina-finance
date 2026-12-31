"""Loading and access checks shared by the bulk transaction services

A bulk edit, a bulk delete and undoing an import all lock their rows inside the caller's readable
scope and check write access on every account behind them before writing anything, so a set
holding one row the caller may not change is refused whole
"""

import uuid
from collections.abc import Collection
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, Result, Select, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.base import PermissionLevel
from app.models.transaction import Transaction
from app.models.user import User
from app.permissions import check_account_access
from app.services.transactions.access_helpers import accessible_account_ids_subquery
from app.services.transactions.accounts import validate_transaction_account_is_not_archived

# Postgres raises these for a lock the caller waited out, and for a lock order it broke as a deadlock,
# as a refund's edit and a bulk change holding its expense can meet
_LOCK_LOST_SQLSTATES = ("55P03", "40P01")

# The most one lock attempt waits before the statement gives up, matching the wait load_locked_run
# in run_locking.py gives an import run. Postgres acquires a multi-row SELECT ... FOR UPDATE's locks
# one row at a time, so a selection whose rows are held by several sessions can wait this long per
# held row rather than once for the whole statement
_BULK_LOCK_WAIT = "10s"


async def load_locked_transactions(
    db: AsyncSession,
    user: User,
    requested_ids: list[uuid.UUID],
) -> list[Transaction]:
    """Load and lock the requested transactions inside the caller's readable scope

    Args:
        db: Active database session
        user: Authenticated user making the change
        requested_ids: Distinct transaction identifiers

    Returns:
        The transactions in id order, locked until the caller's transaction ends

    Raises:
        HTTPException: Another change holds one of the rows, or a transaction was not found
    """
    # An id belonging to someone else is missing from the result rather than silently changing
    # nothing. Locked in id order so two bulk changes over overlapping rows queue behind each other
    # in the same order rather than deadlocking, and held until this transaction commits so no other
    # writer can change a row between this read and the write. The accessible-accounts filter stays
    # the scalar subquery it is; a join would put the lock on the nullable side of an outer join,
    # which Postgres refuses
    query = (
        select(Transaction)
        .where(
            Transaction.id.in_(requested_ids),
            Transaction.account_id.in_(accessible_account_ids_subquery(user.id)),
        )
        .order_by(Transaction.id)
        .with_for_update()
    )
    transactions = list((await _execute_locking(db, query)).scalars().all())
    if len(transactions) != len(requested_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{len(requested_ids) - len(transactions)} of {len(requested_ids)} transactions were not found",
        )
    return transactions


async def load_locked_run_transactions(
    db: AsyncSession,
    user: User,
    import_run_id: uuid.UUID,
) -> list[tuple[uuid.UUID, date]]:
    """Lock every transaction an import run wrote that is still in the caller's readable scope

    Selected by the run rather than by id, since a run can hold a couple of hundred thousand rows
    and the driver caps how many values one statement can bind. Only the account and date of each
    row come back, which is all deleting them needs, so a large run is not loaded whole

    Args:
        db: Active database session
        user: Authenticated user making the change
        import_run_id: Run whose transactions to lock

    Returns:
        The account and date of each transaction, locked until the caller's transaction ends

    Raises:
        HTTPException: Another change holds one of the rows
    """
    query = (
        select(Transaction.account_id, Transaction.dt)
        .where(
            Transaction.import_run_id == import_run_id,
            Transaction.account_id.in_(accessible_account_ids_subquery(user.id)),
        )
        .order_by(Transaction.id)
        .with_for_update(of=Transaction)
    )
    return [(account_id, dt) for account_id, dt in (await _execute_locking(db, query)).all()]


async def lock_transactions(db: AsyncSession, condition: ColumnElement[bool]) -> None:
    """Lock the transactions a condition selects, in id order, until the caller's transaction ends

    Args:
        db: Active database session
        condition: Selects the transactions to lock

    Raises:
        HTTPException: Another change held one of the rows for longer than the wait
    """
    await _execute_locking(db, select(Transaction.id).where(condition).order_by(Transaction.id).with_for_update())


async def _execute_locking(db: AsyncSession, query: Select) -> Result:
    """Run a locking read, giving up with a 409 when another change holds a row too long

    Args:
        db: Active database session
        query: SELECT ... FOR UPDATE to run

    Returns:
        The query's result

    Raises:
        HTTPException: Another change held one of the rows for longer than the wait
    """
    # Bounded for this statement alone, following load_locked_run in run_locking.py. The setting
    # lasts the whole transaction, so leaving it in place would put the same bound on every lock
    # the commit takes afterwards, including the balance snapshot rebuild
    await db.execute(text(f"SET LOCAL lock_timeout = '{_BULK_LOCK_WAIT}'"))
    try:
        result = await db.execute(query)
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) not in _LOCK_LOST_SQLSTATES:
            raise
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Another change reached one of these transactions first",
        ) from exc
    await db.execute(text("SET LOCAL lock_timeout = DEFAULT"))
    return result


async def load_writable_accounts(
    db: AsyncSession,
    user: User,
    account_ids: set[uuid.UUID],
    archived_ok: Collection[uuid.UUID] = (),
) -> list[Account]:
    """Return the given accounts, refusing any the caller cannot write to

    Row-level security also refuses these changes, but with a database error, or by deleting nothing.
    This check comes first so the caller gets a clear refusal, and it alone refuses an archived account

    Args:
        db: Active database session
        user: Authenticated user making the change
        account_ids: Accounts to check
        archived_ok: Archived accounts the change may write to anyway, such as the ones an import
            archived itself when undoing it

    Returns:
        One account row per identifier

    Raises:
        HTTPException: An account refuses the write or is archived
    """
    accounts = []
    for account_id in sorted(account_ids):
        account = await check_account_access(db, account_id, user.id, PermissionLevel.WRITE)
        if account_id not in archived_ok:
            validate_transaction_account_is_not_archived(account)
        accounts.append(account)
    return accounts
