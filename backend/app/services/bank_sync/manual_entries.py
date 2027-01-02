"""Keeping transactions written by hand or from a file out of the days a linked account's bank supplies

Once an account is linked, its bank supplies its transactions from the import start onward, today
and every later day included, so a transaction written any other way on one of those days would
duplicate bank data. A later day counts too, since a payment planned ahead meets the bank's own
record of it once that day comes. Every write that dates a transaction checks here, except a bank
import itself: creating one, an edit that changes its date or account, a bulk edit, both import
commits and the starting balance. Earlier days stay open, and none of it applies once the account is
unlinked. A bank-imported transaction keeps an editable date, but can't leave its account while the
account is linked, and a linked account can't be archived, since archiving writes an adjustment dated
today. Deleted while the account is linked, a bank-imported transaction is dismissed, so the bank
sending it again brings nothing back. Moved out or deleted once the account is unlinked, it leaves the
bank: its bank transaction is deleted, so nothing the bank later says about it reaches the account
it moved to, and the bank sending it again brings it in as a new item.

A link counts from the moment it exists, whether its bank account is active or waiting to be chosen
again. Every check locks the accounts it reads the links of, in a mode a link request's own lock on
the account waits for, so a write and a link made at the same time never both go through: the link
either sees the write's transactions when it works out where its import may start, or the write
sees the link

The rules hold whoever makes the change. Only an account's owner may read its bank records, so these
checks ask the database through functions that answer anyone with write access. Those give the
provider's name, the import start and which transactions the bank sent, and nothing more
"""

import uuid
from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import date
from typing import NamedTuple

from fastapi import HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls.functions import BANK_IMPORTED_TRANSACTION_IDS, LIVE_BANK_LINKS, LOCK_BANK_IMPORTS, RELEASE_BANK_IMPORTS
from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.user import User
from app.services.bank_sync.availability import LIVE_LINK, provider_label
from app.utils.dates import format_day


class LedgerEdit(NamedTuple):
    """One transaction's account and date before an edit and once it applies"""

    transaction_id: uuid.UUID
    account_id: uuid.UUID
    dt: date
    new_account_id: uuid.UUID
    new_dt: date


class _LiveLink(NamedTuple):
    """A linked account's name, the name of the provider it follows and the day its bank import starts"""

    account_name: str
    provider_name: str
    import_start: date


async def refuse_days_a_bank_supplies(
    db: AsyncSession,
    entries: Iterable[tuple[uuid.UUID, date]],
    *,
    name_accounts: bool = False,
) -> None:
    """Refuse new transactions dated on days a linked account's bank supplies

    Args:
        db: Active database session
        entries: The account each transaction to be written lands in, with its date
        name_accounts: Whether a refusal names the account, for a write that can cover more than
            one, since "this account" wouldn't say which

    Raises:
        HTTPException 422: A transaction lands on a linked account on or after its import start,
            saying which provider supplies those days
    """
    dates_by_account: dict[uuid.UUID, list[date]] = defaultdict(list)
    for account_id, day in entries:
        dates_by_account[account_id].append(day)
    if not dates_by_account:
        return
    links = await _read_live_links(db, dates_by_account.keys())
    if not links:
        return
    for account_id in sorted(links):
        _refuse_supplied_days(links[account_id], dates_by_account[account_id], name_account=name_accounts)


async def refuse_edits_a_bank_supplies(db: AsyncSession, edits: Sequence[LedgerEdit], *, name_accounts: bool = False) -> None:
    """Refuse edits that date a transaction on days a linked account's bank supplies, or take a bank-imported one out of its linked account

    Only a changed date or account is checked, so an edit leaving both alone saves wherever the
    transaction sits. A bank-imported transaction's date is the bank's to correct, so it is not
    checked while the transaction stays in its account. Moved out of an account no longer linked, it
    is checked like any other transaction arriving in the account it moves to. A move out of a
    linked account is refused naming that account, since the edit is about to leave it

    Args:
        db: Active database session
        edits: Each edited transaction's account and date before the edit and once it applies
        name_accounts: Whether a refused date names the account, for an edit that can cover more
            than one, since "this account" wouldn't say which

    Raises:
        HTTPException 422: A bank-imported transaction would leave its linked account, an edit
            dates a transaction on a linked account on or after its import start
    """
    changed = [edit for edit in edits if (edit.new_account_id, edit.new_dt) != (edit.account_id, edit.dt)]
    if not changed:
        return
    links = await _read_live_links(db, {edit.account_id for edit in changed} | {edit.new_account_id for edit in changed})
    if not links:
        return
    bank_imported = set(
        await db.scalars(
            text(f"SELECT {BANK_IMPORTED_TRANSACTION_IDS}(:transaction_ids)"),
            {"transaction_ids": [edit.transaction_id for edit in changed]},
        )
    )
    for edit in changed:
        moved = edit.new_account_id != edit.account_id
        if edit.transaction_id in bank_imported:
            source_link = links.get(edit.account_id)
            if moved and source_link is not None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"While the account is linked, transactions from {source_link.provider_name} stay in {source_link.account_name}",
                )
            if not moved:
                continue
        target_link = links.get(edit.new_account_id)
        if target_link is not None:
            _refuse_supplied_days(target_link, [edit.new_dt], name_account=name_accounts)


async def lock_bank_imports(db: AsyncSession, transaction_ids: Iterable[uuid.UUID]) -> None:
    """Lock the bank transactions of these ledger transactions in id order, before the caller locks the ledger transactions

    A delete or a move dismisses or deletes the bank transaction of a bank-imported one, and the sync
    and the review decisions lock a bank transaction before its ledger transaction, so taking them
    in that order here queues a delete or move behind a decision rather than deadlocking with it

    Args:
        db: Active database session
        transaction_ids: The ledger transactions about to be deleted or moved
    """
    await db.execute(text(f"SELECT {LOCK_BANK_IMPORTS}(:transaction_ids)"), {"transaction_ids": list(transaction_ids)})


async def detach_moved_bank_imports(db: AsyncSession, edits: Sequence[LedgerEdit]) -> None:
    """Delete the bank transaction of each bank-imported transaction these edits move to another account, with any review item open on it

    Called after refuse_edits_a_bank_supplies. That refused a move out of a linked account and
    holds the accounts against a new link, so no sync writes these bank transactions meanwhile

    Args:
        db: Active database session
        edits: Each edited transaction's account and date before the edit and once it applies
    """
    moved = [edit.transaction_id for edit in edits if edit.new_account_id != edit.account_id]
    if moved:
        await release_bank_imports(db, moved)


async def release_bank_imports(db: AsyncSession, transaction_ids: Sequence[uuid.UUID]) -> None:
    """Part each bank-imported transaction about to be deleted or moved from its bank transaction

    While the account is linked, the bank transaction is dismissed. A dismissed one no longer names
    its ledger row, so it outlives a delete and the bank sending the transaction again brings nothing
    back. Any correction or removal open on it goes. Once the account is unlinked, its bank transaction
    is deleted. Bank sync's own removals don't come through here, so a bank removal the user approves
    leaves nothing of the transaction

    Args:
        db: Active database session
        transaction_ids: The transactions about to be deleted or moved. The caller has locked them, and
            their bank transactions before them with lock_bank_imports
    """
    await db.execute(text(f"SELECT {RELEASE_BANK_IMPORTS}(:transaction_ids)"), {"transaction_ids": list(transaction_ids)})


async def refuse_archiving_a_linked_account(db: AsyncSession, account: Account, user: User) -> None:
    """Refuse to archive an account while it is linked

    The account is locked the way a link request locks it, so a link being made finishes first and
    is seen here, or waits and finds the account archived

    Args:
        db: Active database session
        account: Account being archived
        user: The person archiving it. Only the owner can unlink an account, so anyone else is told to ask them

    Raises:
        HTTPException 422: The account is linked, saying to which provider
    """
    await db.execute(select(Account.id).where(Account.id == account.id).with_for_update(key_share=True))
    links = await _query_live_links(db, {account.id: account.name})
    if not links:
        return
    way_out = "Please unlink the account first" if account.owner_id == user.id else "Please ask the owner to unlink the account first"
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=f"This account is linked to {links[account.id].provider_name}. {way_out}",
    )


async def _read_live_links(db: AsyncSession, account_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, _LiveLink]:
    """Lock the accounts shared and return the live link of each one linked

    A shared lock waits for a link request's lock on the account and holds the next link request
    back until this write commits. Taken in id order, so writes over several accounts queue behind
    each other rather than deadlocking
    """
    locked = await db.execute(
        select(Account.id, Account.name).where(Account.id.in_(set(account_ids))).order_by(Account.id).with_for_update(read=True)
    )
    return await _query_live_links(db, {account.id: account.name for account in locked})


async def _query_live_links(db: AsyncSession, account_names: dict[uuid.UUID, str]) -> dict[uuid.UUID, _LiveLink]:
    """Return the live link of each linked account among these, named by account and already locked by the caller"""
    rows = await db.execute(
        text(f"SELECT account_id, provider, provider_name, import_start FROM {LIVE_BANK_LINKS}(:account_ids)"),  # noqa: S608
        {"account_ids": list(account_names)},
    )
    return {
        account_id: _LiveLink(account_names[account_id], provider_label(provider, stored_name), import_start)
        for account_id, provider, stored_name, import_start in rows
    }


def _refuse_supplied_days(link: _LiveLink, dates: Iterable[date], *, name_account: bool) -> None:
    """Refuse any date on or after a link's import start, naming the account when asked

    Raises:
        HTTPException 422: One of the dates is supplied by the link's bank
    """
    if any(day >= link.import_start for day in dates):
        transactions = f"the transactions in {link.account_name}" if name_account else "this account's transactions"
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{link.provider_name} supplies {transactions} from {format_day(link.import_start)} onward",
        )


async def read_import_starts(db: AsyncSession, account_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, date]:
    """Return the first day each linked account's bank supplies, for a read that holds no lock

    The write that adds a transaction on one of these days checks again under its own locks, so this
    only tells a list which items such a write would refuse

    Args:
        db: Active database session
        account_ids: The accounts to read

    Returns:
        The import start by account, leaving out an account that isn't linked
    """
    ids = sorted(set(account_ids))
    if not ids:
        return {}
    rows = await db.execute(
        select(BankAccountLink.account_id, BankAccountLink.import_start).where(BankAccountLink.account_id.in_(ids), LIVE_LINK)
    )
    return dict(rows.tuples().all())
