"""Property and vehicle account value service"""

import uuid
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.user import User
from app.services.accounts.access import get_own_personal_account
from app.services.accounts.balance_adjustments import add_balance_adjustment
from app.services.accounts.snapshots import get_current_balances, lock_account_snapshots, refuse_unstorable_balance
from app.services.allowance.require import require_allowance
from app.services.cache_state import mark_cache_changed_for_scope
from app.services.transactions.accounts import require_writable_account
from app.services.transactions.stated_values import lock_stated_values
from app.services.transactions.validation import ADJUSTMENT_ONLY_ACCOUNT_TYPES

_NOT_OWN_ACCOUNT_DETAIL = "Values can only be updated on your own accounts"
_NOT_HELD_AT_VALUE_DETAIL = "Only property and vehicle accounts have a value to update"
_VALUE_UPDATED_NOTE = "Value updated"


async def update_account_value_for_user(db: AsyncSession, account_id: uuid.UUID, value: int, user: User, today: date) -> None:
    """Record the difference between a property or vehicle account's current value and its new one as a balance adjustment

    The difference is worked out here rather than taken from the request, since the page that sent it
    may show an old value. An unchanged value records nothing, so a repeated request is harmless.
    Transactions dated after today are left alone and still change the value once their day comes

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        value: What the account is worth today, in minor units
        user: Authenticated user updating the value
        today: The user's today, which dates the adjustment

    Raises:
        HTTPException: The account isn't visible to the user, isn't their own personal account, isn't a
            property or vehicle, is archived or read-only, or can't hold the value, or the installed
            check refuses another transaction
    """
    account = await get_own_personal_account(db, account_id, user.id, not_own_detail=_NOT_OWN_ACCOUNT_DETAIL)
    if account.account_type not in ADJUSTMENT_ONLY_ACCOUNT_TYPES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_NOT_HELD_AT_VALUE_DETAIL)

    await lock_stated_values(db, account_ids=[account_id])
    account = await _lock_account(db, account_id)
    await require_writable_account(db, user, account)
    refuse_unstorable_balance(account.name, value, figure="value")

    # A repeated request adds no transaction, so a user holding all the transactions they may isn't refused it
    if value == await _get_current_value(db, account_id, today):
        return

    # Every write storing a transaction takes the allowance lock before the snapshot one, so this does too
    await require_allowance(db, user.id, AllowanceKind.TRANSACTION)

    # Undoing an import takes neither lock above, so the balance is read again under the lock it rebuilds it with
    await lock_account_snapshots(db, [account_id])
    current_value = await _get_current_value(db, account_id, today)
    if value == current_value:
        return

    await add_balance_adjustment(
        db,
        account,
        user=user,
        amount=value - current_value,
        adjustment_date=today,
        note=_VALUE_UPDATED_NOTE,
    )
    await mark_cache_changed_for_scope(db, user_id=account.owner_id, group_id=account.group_id)
    await db.commit()


async def _get_current_value(db: AsyncSession, account_id: uuid.UUID, today: date) -> int:
    """Return what the account is worth today, zero while nothing is recorded"""
    return (await get_current_balances(db, [account_id], today)).get(account_id, 0)


async def _lock_account(db: AsyncSession, account_id: uuid.UUID) -> Account:
    """Lock an account's row and return it as it now stands, so archiving and new transactions wait for this write

    The key is left unlocked, since a transaction being saved elsewhere may point at this account while
    it holds a lock this write needs next

    Args:
        db: Active database session
        account_id: Account to lock

    Returns:
        The account, reloaded under the lock

    Raises:
        HTTPException: The account was deleted while this waited for the lock
    """
    account = await db.scalar(
        select(Account).where(Account.id == account_id).with_for_update(key_share=True).execution_options(populate_existing=True),
    )
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")
    return account
