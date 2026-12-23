"""Keeping the values stated on a property or vehicle account while its history changes

These accounts store each value change as the difference from the value before it. The user states
values rather than differences, so each balance adjustment stands for the value right after it.
Correcting, deleting or moving one leaves the values stated by the others as they were, and the next
adjustment takes up the difference
"""

import hashlib
import uuid
from collections.abc import Collection, Iterable
from typing import NamedTuple

from fastapi import HTTPException, status
from sqlalchemy import Row, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.category import Category
from app.models.transaction import BALANCE_TRANSACTION, Transaction
from app.services.accounts.snapshots import refuse_unstorable_balance
from app.services.categories.transfer_rules import BALANCE_ADJUSTMENT_CATEGORY_NAME
from app.services.transactions.validation import ADJUSTMENT_ONLY_ACCOUNT_TYPES

# The namespace separates this protocol's lock inputs from other advisory lock protocols
_STATED_VALUES_LOCK_NAMESPACE = b"lumina:stated-values:"


class _StatedValue(NamedTuple):
    """One adjustment's amount, and what the account was worth right after it."""

    amount: int
    value: int


class AccountStatedValues(NamedTuple):
    """The value each adjustment on a property or vehicle account states, keyed by transaction."""

    account: Account
    by_transaction_id: dict[uuid.UUID, _StatedValue]


async def lock_stated_values(
    db: AsyncSession,
    *,
    transaction_ids: Collection[uuid.UUID] = (),
    account_ids: Collection[uuid.UUID] = (),
) -> None:
    """Queue behind any other change to the history of the property and vehicle accounts a write touches

    One change can rewrite the amounts of other transactions in the account, so two changes would each
    hold a row the other needs. Adding, editing or deleting transactions and updating the value take
    this lock before any row lock, so the second waits for the first. Any other account is left alone

    Args:
        db: Active database session
        transaction_ids: Transactions the write changes, whose accounts are locked
        account_ids: Accounts the write adds to
    """
    changed_accounts = select(Transaction.account_id).where(Transaction.id.in_(transaction_ids))
    locked_ids = await db.scalars(
        select(Account.id).where(
            Account.account_type.in_(ADJUSTMENT_ONLY_ACCOUNT_TYPES),
            Account.id.in_(account_ids) | Account.id.in_(changed_accounts),
        ),
    )
    for lock_key in sorted(_lock_key(account_id) for account_id in locked_ids):
        await db.execute(select(func.pg_advisory_xact_lock(lock_key)))


def _lock_key(account_id: uuid.UUID) -> int:
    """Return the stable signed 64-bit advisory lock key for an account."""
    digest = hashlib.blake2b(_STATED_VALUES_LOCK_NAMESPACE + account_id.bytes, digest_size=8).digest()
    return int.from_bytes(digest, byteorder="big", signed=True)


async def read_stated_values(db: AsyncSession, accounts: Iterable[Account]) -> list[AccountStatedValues]:
    """Return the value each adjustment states, before a write changes them

    Args:
        db: Active database session
        accounts: Accounts the write touches. Any but a property or vehicle is left out

    Returns:
        The stated values, for keep_stated_values once the change is written
    """
    stated_accounts = []
    for account in {account.id: account for account in accounts}.values():
        if account.account_type not in ADJUSTMENT_ONLY_ACCOUNT_TYPES:
            continue
        running = 0
        by_transaction_id = {}
        for row in await _load_history(db, account.id):
            running += row.amount
            if row.is_adjustment:
                by_transaction_id[row.id] = _StatedValue(row.amount, running)
        stated_accounts.append(AccountStatedValues(account, by_transaction_id))
    return stated_accounts


async def keep_stated_values(
    db: AsyncSession,
    before: Iterable[AccountStatedValues],
    *,
    amount_set_ids: Collection[uuid.UUID] = (),
) -> None:
    """Work out each adjustment's amount again, so the values the write didn't change stay as stated

    An adjustment the write added, or whose amount the write set, keeps the amount the user gave
    and states the value that amount leads to. A transaction that isn't an adjustment, which an import
    could once save here, keeps its amount too. Runs once the write is flushed and before balances are
    rebuilt, whose rebuild starts at the earliest change and so covers every amount rewritten here

    Args:
        db: Active database session
        before: What read_stated_values returned before the write
        amount_set_ids: Transactions whose amount a bulk write set, some of which may already have held it

    Raises:
        HTTPException: The write states a value below zero, or one past what an account can hold
    """
    for account, by_transaction_id in before:
        running = 0
        for row in await _load_history(db, account.id):
            stated = by_transaction_id.get(row.id) if row.is_adjustment else None
            if stated is None or row.amount != stated.amount or row.id in amount_set_ids:
                running += row.amount

                # Only a value this write states is refused, so one already below zero doesn't hold back its own correction
                if row.is_adjustment:
                    _refuse_unholdable_value(account, running)
                continue
            if stated.value - running != row.amount:
                await db.execute(update(Transaction).where(Transaction.id == row.id).values(amount=stated.value - running))
            running = stated.value


def _refuse_unholdable_value(account: Account, value: int) -> None:
    """Refuse a value below zero, or one past what an account can hold"""
    if value < 0:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"{account.name} would be worth less than zero")
    refuse_unstorable_balance(account.name, value, figure="value")


async def _load_history(db: AsyncSession, account_id: uuid.UUID) -> list[Row]:
    """Return an account's transactions oldest first, each with whether it is a balance adjustment

    Transactions on one day follow the order they were recorded in
    """
    is_adjustment = Category.is_system.is_(True) & (Category.name == BALANCE_ADJUSTMENT_CATEGORY_NAME)
    result = await db.execute(
        select(Transaction.id, Transaction.amount, is_adjustment.label("is_adjustment"))
        .join(Category, Category.id == Transaction.category_id)
        .where(Transaction.account_id == account_id, BALANCE_TRANSACTION)
        .order_by(Transaction.dt, Transaction.created_at, Transaction.id),
    )
    return list(result.all())
