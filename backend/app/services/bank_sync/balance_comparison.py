"""Comparing the bank's balance for a linked account with the ledger's

The bank's figure is its balance as of its balance date, from the latest listing or sync that read
the bank account. The ledger's is the account's balance at the end of that date in the owner's profile
timezone, so transactions dated later, future-dated ones included, are left out. The comparison only
informs: a difference never adjusts the ledger or changes a total unless the user records the
balance match it offers. The bank's balance already holds the items still waiting for review, so
the match leaves out what approving them would change by that date, and the ledger matches the
bank once they are approved
"""

import uuid
from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_connection import BankAccountLink, BankExternalAccount, BankLinkState
from app.models.bank_transaction import BankTransaction, ReviewItemSource
from app.models.transaction import Transaction
from app.schemas.bank_sync import BalanceMatchResponse, BankBalanceResponse
from app.services.accounts.snapshots import get_current_balances
from app.services.bank_sync.availability import LINK_LISTING
from app.services.bank_sync.review_state import IS_REVIEW_ITEM, LedgerEntry, approved_entry
from app.utils.dates import resolve_timezone


async def compare_bank_balance(db: AsyncSession, link: BankAccountLink, *, tz: str) -> BankBalanceResponse | None:
    """Return a live link's bank balance beside its account's ledger balance on the bank's balance date

    This is the one place the bank's balance meets the ledger's. The bank's keeps the sign it was
    sent with, unless the link says its bank gives what a card owes as a positive balance, the
    opposite of the ledger, which keeps a liability negative. Then it is read with the opposite sign,
    so the balance shown, the difference and the match offered all follow. Its balance date is taken as
    the moment the balance was read. That moment's day is the owner's, not a bank date like a posted
    stamp at noon UTC. That isn't checked against a real provider's data yet

    Args:
        db: The owner's session
        link: A live link
        tz: The owner's profile timezone

    Returns:
        The balances and the ledger against the bank. None until the link first syncs, and while it
        waits for its bank account to be chosen again, since the provider may list another account or
        another currency under it by then, or while the bank gives no balance date

    Raises:
        HTTPException 422: The profile's timezone no longer resolves
    """
    return (await compare_bank_balances(db, [link], tz=tz)).get(link.id)


async def compare_bank_balances(db: AsyncSession, links: Sequence[BankAccountLink], *, tz: str) -> dict[uuid.UUID, BankBalanceResponse]:
    """Return what compare_bank_balance does for each link, by link id, leaving out the links it returns None for

    One query reads the bank accounts, and one the ledger balances for each day they are as of,
    usually the same day for a whole connection
    """
    synced = {link.id: link for link in links if link.state == BankLinkState.ACTIVE and link.last_success_at is not None}
    if not synced:
        return {}
    listed = await db.execute(
        select(BankAccountLink.id, BankExternalAccount)
        .join(BankExternalAccount, LINK_LISTING)
        .where(BankAccountLink.id.in_(synced), BankExternalAccount.balance_at.is_not(None))
    )
    bank_accounts = dict(listed.tuples().all())
    accounts_by_day: dict[date, list[uuid.UUID]] = defaultdict(list)
    for link_id, bank_account in bank_accounts.items():
        accounts_by_day[read_balance_day(bank_account.balance_at, tz=tz)].append(synced[link_id].account_id)
    ledger_balances: dict[uuid.UUID, int] = {}
    for balance_day, account_ids in accounts_by_day.items():
        ledger_balances |= await get_current_balances(db, account_ids, balance_day)

    balances = {}
    for link_id, bank_account in bank_accounts.items():
        link = synced[link_id]
        ledger_balance = ledger_balances.get(link.account_id, 0)
        amount = bank_account.balance
        if amount is not None and link.bank_reports_owed_as_positive:
            amount = -amount
        balances[link_id] = BankBalanceResponse(
            amount=amount,
            available=bank_account.available_balance,
            available_unreadable=bank_account.available_balance_unreadable,
            balance_date=bank_account.balance_at,
            ledger_balance=ledger_balance,
            difference=None if amount is None else ledger_balance - amount,
        )
    return balances


def read_balance_day(balance_at: datetime, *, tz: str) -> date:
    """Return the owner's day the bank's balance is as of. The ledger is compared at the end of that day

    Raises:
        HTTPException 422: The profile's timezone no longer resolves
    """
    return balance_at.astimezone(resolve_timezone(tz)).date()


def match_adjustment_date(link: BankAccountLink) -> date:
    """Return the day a balance match is recorded on: the day before the import start, the latest the bank doesn't supply

    The check on the days a bank supplies never applies to that day
    """
    return link.import_start - timedelta(days=1)


async def describe_balance_match(
    db: AsyncSession, link: BankAccountLink, balance: BankBalanceResponse | None, *, tz: str
) -> BalanceMatchResponse | None:
    """Return the balance adjustment that brings the link's ledger to the bank's balance once the items waiting are approved

    The offer is read afresh each time, so it follows every change to the ledger, the bank's balance
    and the items waiting, and it returns after a match whenever a new gap opens

    Args:
        db: The owner's session
        link: A live link
        balance: What compare_bank_balance returned for it
        tz: The owner's profile timezone

    Returns:
        The match, or None while an import runs, the balances don't compare, what approving the items
        waiting would change isn't known, or there is nothing to record

    Raises:
        HTTPException 422: The profile's timezone no longer resolves
    """
    if link.importing or balance is None or balance.difference is None:
        return None
    waiting = (await sum_waiting_changes(db, {link.account_id: read_balance_day(balance.balance_date, tz=tz)}))[link.account_id]
    return None if waiting is None else offer_balance_match(link, balance, waiting)


def offer_balance_match(link: BankAccountLink, balance: BankBalanceResponse, waiting_amount: int) -> BalanceMatchResponse | None:
    """Return the adjustment closing a known difference once the items waiting are approved, or None when nothing is left to record"""
    amount = -balance.difference - waiting_amount
    if amount == 0:
        return None
    return BalanceMatchResponse(amount=amount, waiting_amount=waiting_amount, adjustment_date=match_adjustment_date(link))


async def sum_waiting_changes(db: AsyncSession, through: Mapping[uuid.UUID, date]) -> dict[uuid.UUID, int | None]:
    """Return how much approving each account's items waiting for review as the bank sent them would move its balance at the end of a day

    Each item counts as the ledger row approving it leaves less the row it has now, each only when
    dated by the end of the day, so an item dated later moves nothing and one moved past the day
    gives its amount back

    Args:
        db: The owner's session
        through: The last day each account's balance takes in, by account

    Returns:
        Signed minor units by account, zero for one with nothing waiting, or None when an item dated by
        the end of the day has a bank amount the account's currency can't hold, since the amount
        the user gives it isn't known yet
    """
    totals: dict[uuid.UUID, int | None] = dict.fromkeys(through, 0)
    if not through:
        return totals
    rows = await db.execute(
        select(BankTransaction, Transaction.dt, Transaction.amount)
        .outerjoin(Transaction, Transaction.id == BankTransaction.transaction_id)
        .where(BankTransaction.account_id.in_(through), IS_REVIEW_ITEM, BankTransaction.source == ReviewItemSource.BANK)
    )
    for record, ledger_date, ledger_amount in rows:
        last_day = through[record.account_id]
        total = totals[record.account_id]
        if total is None:
            continue
        ledger = None if record.transaction_id is None else LedgerEntry(ledger_date, ledger_amount)
        approved = approved_entry(record, ledger)
        if approved is not None and approved.amount is None and approved.dt <= last_day:
            totals[record.account_id] = None
            continue
        totals[record.account_id] = total + _amount_through(approved, last_day) - _amount_through(ledger, last_day)
    return totals


def _amount_through(entry: LedgerEntry | None, through: date) -> int:
    """Return a ledger row's amount when it is dated by the end of the day, otherwise zero"""
    return entry.amount if entry is not None and entry.dt <= through else 0
