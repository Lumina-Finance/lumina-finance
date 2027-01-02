"""Deleting a transaction from a linked account

A bank-imported transaction deleted while its account is linked, whatever the link waits on, is
dismissed: its bank transaction stays with only its identity, so the bank sending it again brings
nothing back. A manual one deletes as usual, and a bank-imported one deleted once the account is
unlinked takes its bank transaction with it
"""

import asyncio
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.models.account import Account
from app.models.bank_connection import BankLinkState
from app.models.bank_transaction import BankTransaction, OpenReviewKind
from app.models.transaction import Transaction
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import (
    _balances,
    _build_bank_link,
    _commit_listed_connection,
    _is_dismissed,
    _record_bank_source,
    _review_page,
    _still_stored,
)
from tests.routes.support.lock_helpers import _wait_until_waiting_on
from tests.routes.support.manual_entry_helpers import (
    COFFEE_DAY,
    _acting_as_role,
    _added_id,
    _commit_link,
    _dates_in,
    _Ledger,
    _ledger,
    _unlink,
)


async def _delete(client, ledger: _Ledger, transaction_id: str):
    """Delete one transaction through the route"""
    return await client.delete(f"/transactions/{transaction_id}", headers=ledger.headers)


@pytest.mark.parametrize(
    ("role", "state"),
    [("owner", BankLinkState.ACTIVE), ("owner", BankLinkState.CHOOSE_ACCOUNT), ("writer", BankLinkState.ACTIVE)],
)
async def test_deleting_a_bank_imported_transaction_while_its_account_is_linked_dismisses_it(client, role, state):
    """Everyday's bank-imported 4.50 Coffee leaves the ledger and the balance, and its bank transaction stays dismissed"""
    ledger = await _ledger(client)
    actor = await _acting_as_role(client, ledger, role)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id, state=state)
    record_id = await _record_bank_source(coffee_id)
    assert (await _balances(ledger.everyday_id))[-1][1] == -450

    deleted = await _delete(client, actor, coffee_id)

    assert deleted.status_code == 204, deleted.text
    assert await _dates_in(ledger.everyday_id) == []
    assert all(balance == 0 for _, balance in await _balances(ledger.everyday_id))
    assert await _is_dismissed(record_id)


async def test_deleting_a_bank_imported_transaction_clears_every_decision_and_change_waiting_on_it(client):
    """The bank removed the Coffee after a correction still undecided, and the user had declined one change and kept a description

    Nothing of them is left once the Coffee is deleted, so nothing about it waits for review. The bank's other Coffee that
    day keeps everything
    """
    ledger = await _ledger(client)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    other_coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id)
    record_id = await _record_bank_source(coffee_id)
    other_record_id = await _record_bank_source(other_coffee_id, "TRN-1002")
    async with TestSession() as session:
        record = await session.get_one(BankTransaction, record_id)
        record.open_kind = OpenReviewKind.REMOVAL
        record.removed_at = datetime(2026, 10, 4, 9, tzinfo=UTC)
        record.previous_values = {"amount": -450}
        record.declined_observation = {"date": "2026-07-12", "amount": -475, "description": "COFFEE"}
        record.kept_description = "COFFEE BAR"
        await session.commit()
    assert len((await _review_page(client, ledger.headers))["items"]) == 1

    deleted = await _delete(client, ledger, coffee_id)

    assert deleted.status_code == 204, deleted.text
    assert await _is_dismissed(record_id)
    assert not await _is_dismissed(other_record_id)
    assert (await _review_page(client, ledger.headers))["items"] == []


async def test_deleting_a_manual_transaction_on_a_linked_account_goes_through(client):
    """A 12 July Coffee entered by hand before Everyday was linked deletes as usual"""
    ledger = await _ledger(client)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id)

    deleted = await _delete(client, ledger, coffee_id)

    assert deleted.status_code == 204, deleted.text
    assert await _dates_in(ledger.everyday_id) == []


async def test_a_bank_imported_transaction_deletes_once_its_account_is_unlinked_taking_its_bank_transaction(client):
    """Once Everyday is unlinked, its bank-imported 12 July Coffee deletes, leaving nothing of its bank identity"""
    ledger = await _ledger(client)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id)
    record_id = await _record_bank_source(coffee_id)
    await _unlink(client, ledger, ledger.everyday_id)

    deleted = await _delete(client, ledger, coffee_id)

    assert deleted.status_code == 204, deleted.text
    assert await _dates_in(ledger.everyday_id) == []
    assert not await _still_stored(record_id)


async def test_deleting_waits_for_a_link_being_made_and_then_dismisses(client):
    """A link holding Everyday as the link request does commits first, and deleting the 12 July Coffee an earlier link imported then finds it"""
    ledger = await _ledger(client)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    record_id = await _record_bank_source(coffee_id)
    connection = await _commit_listed_connection(ledger.user_id)

    async with TestSession() as linking:
        await linking.execute(select(Account.id).where(Account.id == uuid.UUID(ledger.everyday_id)).with_for_update(key_share=True))
        account = await linking.get_one(Account, uuid.UUID(ledger.everyday_id))
        linking.add(_build_bank_link(account, connection))
        await linking.flush()
        linking_pid = await linking.scalar(select(func.pg_backend_pid()))
        deleting = asyncio.create_task(_delete(client, ledger, coffee_id))
        await _wait_until_waiting_on(linking_pid, deleting)
        await linking.commit()
    deleted = await asyncio.wait_for(deleting, 10)

    assert deleted.status_code == 204, deleted.text
    assert await _dates_in(ledger.everyday_id) == []
    assert await _is_dismissed(record_id)


@pytest.mark.parametrize("role", ["owner", "writer"])
async def test_deleting_waits_for_a_sync_storing_a_correction_and_then_dismisses(client, role):
    """A sync holding the Coffee's bank transaction commits the bank's change to 4.75 first, and the delete clears that too

    The delete waits before it holds the Coffee itself, which the sync takes next, so neither ends up waiting for the other
    """
    ledger = await _ledger(client)
    actor = await _acting_as_role(client, ledger, role)
    coffee_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id)
    record_id = await _record_bank_source(coffee_id, bank_amount=-450)

    async with TestSession() as syncing:
        record = await syncing.get_one(BankTransaction, record_id, with_for_update=True)
        record.observed_amount = -475
        record.open_kind = OpenReviewKind.CORRECTION
        record.previous_values = {"amount": -450}
        await syncing.flush()
        syncing_pid = await syncing.scalar(select(func.pg_backend_pid()))
        deleting = asyncio.create_task(_delete(client, actor, coffee_id))
        await _wait_until_waiting_on(syncing_pid, deleting)
        await syncing.execute(select(Transaction.id).where(Transaction.id == uuid.UUID(coffee_id)).with_for_update(nowait=True))
        await syncing.commit()
    deleted = await asyncio.wait_for(deleting, 10)

    assert deleted.status_code == 204, deleted.text
    assert await _dates_in(ledger.everyday_id) == []
    assert await _is_dismissed(record_id)
