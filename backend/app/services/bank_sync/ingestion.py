"""Storing the booked records a sync brings back as review items

A booked record is identified by its account, provider, bank account and the provider's
transaction ID, so the same ID from another provider or bank account, or sent into another
account, is another transaction. An unknown identity becomes an item awaiting review,
outside the ledger and every calculation, since nothing can fill in its merchant and category yet.
An item still waiting has its bank values refreshed in place, a dismissed one stays dismissed
whatever the bank now says, and one already in the ledger has its bank values stored and any
correction they make opened (corrections.py). The exception is a date range import the user asked
to bring dismissed items back: a dismissed one it reports, dated inside the range and with an
amount, waits for review again with the bank's values, as a new item would.

A record the provider explicitly reports removed takes out an item still waiting, with no review
task and nothing kept, so the same transaction sent later is a new import, and opens a removal on
one in the ledger (corrections.py). It changes nothing for a transaction never brought in
or dismissed. A transaction merely missing from a response is never treated as removed, since a
provider that reports no removals says nothing about what it leaves out.

A new record dated before the link's import start is left out, but never one dated before the
window that brought it back, since a provider can date a record the day before the window it came
back in, and the window before it ended at that midnight and didn't include it. A date range
import's window brings in only new records dated inside the range. The import start
decides only which records come in, so one already stored that the bank now dates before it is
stored like any other change: an item waiting keeps waiting with the new date, and one in the
ledger has its correction opened.

An amount that can't be stored exactly in the account's currency is kept as the bank sent it, with
no amount, so its item waits for the user to enter one rather than being rounded or dropped

An owner who skips review has the new items their rules gave a merchant and a category added to the ledger
as they arrive, in a savepoint each, so one the ledger refuses waits for review instead. An item filled from
the owner's past transactions instead of by a rule always waits

Before any of it is stored, the installed allowance check is asked once for the new items the whole
delivery brings (find_new_items_refusal). A no stores nothing for the connection, which the sync
records as the links' failed attempt

Every item the call writes as waiting, a new one, a dismissed one brought back and one still waiting
whose bank values changed, is put through the owner's import rules, and what they give is saved on it
with the digest of the rules (arrival_fills.py). One the bank resends unchanged is left as it is
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind, Refusal, is_allowance_check_installed
from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition
from app.models.user import ImportRulesMode, User
from app.schemas.transaction import TransactionEntry
from app.services.accounts.snapshots import recompute_account_snapshots, sort_by_snapshot_lock
from app.services.allowance.require import find_record_refusal, require_stored_transactions
from app.services.bank_sync.approve_all import MAX_ADDED_PER_PRESS
from app.services.bank_sync.arrival_fills import ArrivingItem, SavedFill, fill_arriving_items
from app.services.bank_sync.corrections import store_accepted_observations
from app.services.bank_sync.holds import is_hold
from app.services.bank_sync.providers.contract import ProviderRecord
from app.services.bank_sync.range_days import RangeImport, brings_in
from app.services.bank_sync.review_decisions import write_new_item
from app.services.bank_sync.saved_fills import is_addable, read_saved_fill, read_saved_targets, saved_item_of
from app.services.bank_sync.transaction_hash import hash_bank_transaction_id
from app.services.cache_state import mark_user_cache_changed

logger = logging.getLogger(__name__)


async def find_new_items_refusal(
    db: AsyncSession,
    owner_id: uuid.UUID,
    deliveries: Sequence[tuple[BankAccountLink, Sequence[ProviderRecord]]],
    *,
    running: RangeImport | None = None,
) -> Refusal | None:
    """Ask the installed allowance check whether the owner may store the new items these deliveries would write, and return its refusal or None

    Asked once for every link of a connection together, since one owner holds them all, and read
    with no lock, so a sync is never held up. An item is new when no bank transaction of that account, provider,
    bank account and ID is stored, so a bank sending a window again counts nothing twice. One the user
    dismissed that a date range brings back is left out of the count, since it is already stored

    Args:
        db: The link owner's session
        owner_id: The owner of every link
        deliveries: Each link, with the records its bank account came back with whole
        running: The date range import of the one link a range's window was fetched for, or None

    Returns:
        The refusal, or None when the owner may store them all or no check is installed
    """
    if not is_allowance_check_installed():
        return None
    new_items = 0
    for link, records in deliveries:
        arriving = {
            transaction_hash: record
            for transaction_hash, record in _booked_records(link, records).items()
            if not record.removed and brings_in(link, record.date, running) and not is_hold(record)
        }
        if not arriving:
            continue
        stored = await db.scalars(
            select(BankTransaction.external_transaction_hash).where(
                BankTransaction.account_id == link.account_id,
                BankTransaction.provider == link.provider,
                BankTransaction.external_account_id == link.external_account_id,
                BankTransaction.external_transaction_hash.in_(list(arriving)),
            )
        )
        new_items += len(arriving) - len(set(stored))
    if new_items == 0:
        return None
    return await find_record_refusal(db, owner_id, AllowanceKind.TRANSACTION, adding=new_items)


@dataclass
class AddBudget:
    """How many more items an owner who skips review may have added to the ledger, shared by every call of one job"""

    remaining: int


async def store_booked_records(
    db: AsyncSession,
    deliveries: Sequence[tuple[BankAccountLink, Sequence[ProviderRecord]]],
    *,
    observed_at: datetime,
    running: RangeImport | None = None,
    add_budget: AddBudget | None = None,
) -> bool:
    """Store the booked records each link's bank account came back with as review items, or as what the bank now says about ones in the ledger

    The caller locked the links and commits. The stored bank transactions these records name are
    locked in id order, after the links, so a review decision committed while the sync fetched is
    seen here and kept. The ledger rows a correction compares with are locked after them, and the
    owner's cache row is left for last

    Args:
        db: The link owner's session
        deliveries: Each link to store for, with the records its bank account came back with whole
        observed_at: When the request that brought the records was sent
        running: The date range import of the one link a range's window was fetched for, or None
            for a routine window
        add_budget: What a job's calls share for the items added without review, or None for a call of its own

    Returns:
        Whether anything stored changed, so the caller tells the owner's open pages
    """
    wanted = [(link, _booked_records(link, records)) for link, records in deliveries]
    wanted = [(link, booked) for link, booked in wanted if booked]
    if not wanted:
        return False

    stored = await db.scalars(
        select(BankTransaction)
        .where(
            or_(
                *(
                    and_(
                        BankTransaction.account_id == link.account_id,
                        BankTransaction.provider == link.provider,
                        BankTransaction.external_account_id == link.external_account_id,
                        BankTransaction.external_transaction_hash.in_(list(booked)),
                    )
                    for link, booked in wanted
                )
            )
        )
        .order_by(BankTransaction.id)
        .with_for_update()
    )

    known = {(row.account_id, row.provider, row.external_account_id, row.external_transaction_hash): row for row in stored}

    changed = False
    waiting: list[_WaitingWrite] = []
    accepted: list[tuple[BankTransaction, dict[str, Any]]] = []
    removed: list[BankTransaction] = []
    for link, booked in wanted:
        for transaction_hash, record in booked.items():
            row = known.get((link.account_id, link.provider, link.external_account_id, transaction_hash))
            if record.removed:
                # A transaction never brought in has nothing to remove, a dismissal stands whatever the
                # bank says, and a removal already recorded is the same one delivered again
                if row is None or row.disposition == BankTransactionDisposition.DISMISSED or row.removed_at is not None:
                    continue
                if row.disposition == BankTransactionDisposition.ACCEPTED:
                    removed.append(row)
                else:
                    await db.delete(row)
                changed = True
                continue

            observation = _observation(record)
            if row is None:
                # A zero amount can't be approved or put in the ledger, so it is a hold (holds.py)
                if not brings_in(link, record.date, running) or is_hold(record):
                    continue
                waiting.append(_WaitingWrite(link, transaction_hash, observation, row=None))
                changed = True

            elif row.disposition == BankTransactionDisposition.DISMISSED:
                # Only a range asked to bring dismissed items back does, and only those dated inside it
                if running is None or not running.restores_dismissed or not brings_in(link, record.date, running) or is_hold(record):
                    continue
                waiting.append(_WaitingWrite(link, transaction_hash, observation, row=row))
                changed = True

            # Writing only what changed leaves a record's version alone when the bank resends it as
            # it was, so a bulk add or dismiss of items selected before a routine re-read still takes them. One
            # the bank had reported removed is back, however unchanged
            elif row.removed_at is None and not _differs(row, observation):
                continue
            elif row.disposition == BankTransactionDisposition.ACCEPTED:
                accepted.append((row, observation))
                changed = True
            else:
                waiting.append(_WaitingWrite(link, transaction_hash, observation, row=row))
                changed = True
    created = await _write_waiting_items(db, waiting, observed_at)

    # Skip review applies to a scheduled sync and Sync now only. A link's first import, a reconnect's and a
    # date range's all keep every item waiting, so the person sees what a new history brought
    syncing_routinely = {link.account_id for link, _ in wanted if not link.importing} if running is None else set()
    routine = [row for row in created if row.account_id in syncing_routinely]
    if await _add_without_review(db, routine, add_budget or AddBudget(MAX_ADDED_PER_PRESS)):
        changed = True
    if accepted or removed:
        await store_accepted_observations(db, accepted, removed, observed_at=observed_at)
    await db.flush()
    return changed


@dataclass(frozen=True)
class _WaitingWrite:
    """An item the call writes as waiting: a new one, a dismissed one a range brings back, or one still waiting whose bank values changed

    Attributes:
        link: The link whose bank account sent it
        transaction_hash: The keyed hash of the provider's transaction ID
        observation: The bank transaction columns the record fills
        row: The stored bank transaction, or None for a new item
    """

    link: BankAccountLink
    transaction_hash: str
    observation: dict[str, Any]
    row: BankTransaction | None


async def _write_waiting_items(db: AsyncSession, waiting: Sequence[_WaitingWrite], observed_at: datetime) -> list[BankTransaction]:
    """Put the waiting items through the owner's import rules and write each with its saved values, in one write apiece

    Nothing is written to the session before the rules are read, since reading them flushes it, and
    an item written and then updated again would cost two statements and move its version twice

    Returns:
        The new items written, which an owner who skips review may have added to the ledger
    """
    filled: list[tuple[_WaitingWrite, SavedFill]] = []
    for owner_id in dict.fromkeys(write.link.owner_id for write in waiting):
        owned = [write for write in waiting if write.link.owner_id == owner_id]
        arriving = [
            ArrivingItem(
                write.link.account_id, write.observation["description"], write.observation["note"], write.observation["observed_amount"]
            )
            for write in owned
        ]
        filled.extend(zip(owned, await fill_arriving_items(db, owner_id, arriving), strict=True))
    created: list[BankTransaction] = []
    for write, fill in filled:
        values = {"rule_fill": fill.rule_fill, "rules_version": fill.rules_version, "observed_at": observed_at, **write.observation}
        if write.row is None:
            row = BankTransaction(
                owner_id=write.link.owner_id,
                account_id=write.link.account_id,
                provider=write.link.provider,
                external_account_id=write.link.external_account_id,
                external_transaction_hash=write.transaction_hash,
                disposition=BankTransactionDisposition.AWAITING_REVIEW,
                **values,
            )
            db.add(row)
            created.append(row)
            continue
        write.row.disposition = BankTransactionDisposition.AWAITING_REVIEW
        for column, value in values.items():
            setattr(write.row, column, value)
    return created


async def _add_without_review(db: AsyncSession, created: Sequence[BankTransaction], budget: AddBudget) -> bool:
    """Add to the ledger the new items of an owner who skips review that their rules gave a merchant and a category

    Only a brand-new item is added, never one that waited before or a dismissed one a range brings
    back. Each add is written in a savepoint, so one the ledger refuses stays waiting like any
    other item and the sync carries on. At most a press's worth is added in one call, in the order
    balances are rebuilt in, and each account's balances are rebuilt once after, from its earliest date.
    The allowance check is asked once for each owner's batch, and a refusal leaves all of it waiting

    Args:
        db: The link owner's session
        created: The new items this call wrote
        budget: How many more items the job may add, which each add takes one from

    Returns:
        Whether any item was added
    """
    # A merchant and a category matched from past transactions never skip review, so only the values a rule gave count
    ruled = [row for row in created if _rules_gave_merchant_and_category(row.rule_fill)]
    owners = {row.owner_id for row in ruled}
    if not owners:
        return False
    skipping = set(await db.scalars(select(User.id).where(User.id.in_(owners), User.import_rules_mode == ImportRulesMode.SKIP_REVIEW)))
    if not skipping:
        return False
    await db.flush()
    accounts = {
        account.id: account
        for account in await db.scalars(select(Account).where(Account.id.in_({row.account_id for row in ruled if row.owner_id in skipping})))
    }
    added = False
    for owner_id in skipping:
        owned = [row for row in ruled if row.owner_id == owner_id]
        items = [saved_item_of(row, accounts[row.account_id].is_archived) for row in owned]
        targets = await read_saved_targets(db, owner_id, items)
        chosen = []
        for row, item in zip(owned, items, strict=True):
            fill = read_saved_fill(item, targets)
            if is_addable(item, fill):
                chosen.append((row, fill))
        account_order = {account_id: place for place, account_id in enumerate(sort_by_snapshot_lock(row.account_id for row, _ in chosen))}
        chosen.sort(key=lambda pair: (account_order[pair[0].account_id], pair[0].id))
        batch = chosen[: max(budget.remaining, 0)]
        try:
            async with db.begin_nested():
                await require_stored_transactions(db, owner_id, (accounts[row.account_id].group_id for row, _ in batch))
        except HTTPException, SQLAlchemyError:
            # Asked once for the batch, so a refusal, or a wait for the owner's lock that ran out, leaves each item waiting for review
            logger.info("The allowance check kept a batch of new bank items from the ledger, so they wait for review", exc_info=True)
            continue
        user = await db.get_one(User, owner_id)
        earliest: dict[uuid.UUID, date] = {}
        for row, fill in batch:
            entry = TransactionEntry(
                dt=row.observed_date,
                amount=row.observed_amount,
                merchant_id=fill.merchant.value,
                category_id=fill.category.value,
                tag_ids=[tag.value for tag in fill.tags],
            )
            try:
                async with db.begin_nested():
                    await write_new_item(db, user, row, accounts[row.account_id], entry, rebuild_balances=False, asked=True)
            except HTTPException, SQLAlchemyError:
                logger.exception("A new bank item couldn't be added without review, so it waits for review")
                continue
            budget.remaining -= 1
            earliest[row.account_id] = min(earliest.get(row.account_id, row.observed_date), row.observed_date)
        if earliest:
            await recompute_account_snapshots(db, earliest)
            await mark_user_cache_changed(db, owner_id)
            added = True
    return added


def _rules_gave_merchant_and_category(rule_fill: dict[str, Any] | None) -> bool:
    """Return whether saved values hold a merchant and a category that a rule gave, since every value saved from a rule names it"""
    return rule_fill is not None and all("rule" in rule_fill.get(key, {}) for key in ("merchant", "category"))


def _differs(row: BankTransaction, observation: dict[str, Any]) -> bool:
    """Return whether an observation holds any value the stored record doesn't"""
    return any(getattr(row, column) != value for column, value in observation.items())


def _booked_records(link: BankAccountLink, records: Sequence[ProviderRecord]) -> dict[str, ProviderRecord]:
    """Return a link's records of booked transactions by the keyed hash of their transaction ID, those the provider reports removed included

    Pending records are display data kept apart from the review inbox. An ID sent twice in one
    response is one transaction, so the later record of it stands, whether it lists the transaction
    or reports it removed
    """
    return {
        hash_bank_transaction_id(link.provider, link.external_account_id, record.external_id): record
        for record in records
        if not record.pending
    }


def _observation(record: ProviderRecord) -> dict[str, Any]:
    """Return the bank transaction columns a record's observation fills"""
    return {
        "observed_date": record.date,
        "observed_amount": record.amount,
        "raw_amount": record.stored_raw_amount,
        "description": record.description,
        "note": record.note,
        "merchant": record.merchant,
    }
