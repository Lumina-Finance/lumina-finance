"""Adding a manual transaction to a linked account

The days the bank supplies are refused, from the import start onward, and taken again once the
account is unlinked
"""

import asyncio
import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import func, select, update

from app.models.account import Account
from app.models.bank_connection import BankAccountLink, BankLinkState
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _build_bank_link, _commit_listed_connection
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.support.manual_entry_helpers import (
    BEFORE,
    IMPORT_START,
    INSIDE,
    LATER,
    SUPPLIED,
    TODAY,
    _acting_as_role,
    _add,
    _commit_link,
    _dates_in,
    _ledger,
    _unlink,
)


@pytest.mark.parametrize("day", INSIDE)
async def test_a_manual_transaction_dated_on_or_after_the_import_start_is_refused(client, day):
    """Adding a Coffee to Everyday on a day Fake Bank supplies, a later day included, is refused, naming the range"""
    ledger = await _ledger(client)
    await _commit_link(ledger, ledger.everyday_id)

    added = await _add(client, ledger, ledger.everyday_id, day)

    assert added.status_code == 422, added.text
    assert added.json()["detail"] == SUPPLIED
    assert await _dates_in(ledger.everyday_id) == []


async def test_a_manual_transaction_dated_before_the_import_start_saves(client):
    """31 May is before the days Fake Bank supplies, so it saves"""
    ledger = await _ledger(client)
    await _commit_link(ledger, ledger.everyday_id)

    added = await _add(client, ledger, ledger.everyday_id, BEFORE)

    assert added.status_code == 201, added.text
    assert await _dates_in(ledger.everyday_id) == [BEFORE]


async def test_someone_with_write_access_meets_the_days_the_bank_supplies(client):
    """A person Everyday is shared with can't add a transaction today either, and can on 31 May"""
    ledger = await _ledger(client)
    writer = await _acting_as_role(client, ledger, "writer")
    await _commit_link(ledger, ledger.everyday_id)

    today = await _add(client, writer, ledger.everyday_id, TODAY)
    day_before = await _add(client, writer, ledger.everyday_id, BEFORE)

    assert today.status_code == 422, today.text
    assert today.json()["detail"] == SUPPLIED
    assert day_before.status_code == 201, day_before.text
    assert await _dates_in(ledger.everyday_id) == [BEFORE]


async def test_a_manual_transaction_inside_a_date_range_import_saves(client):
    """Everyday imports March as a date range. The bank fetches those days once, so 15 March stays open to manual entries"""
    ledger = await _ledger(client)
    await _commit_link(ledger, ledger.everyday_id)
    async with TestSession() as session:
        await session.execute(
            update(BankAccountLink)
            .where(BankAccountLink.account_id == uuid.UUID(ledger.everyday_id))
            .values(
                range_first_day=date(2026, 3, 1),
                range_last_day=date(2026, 3, 31),
                range_next_day=date(2026, 3, 1),
                range_restores_dismissed=False,
            )
        )
        await session.commit()

    added = await _add(client, ledger, ledger.everyday_id, date(2026, 3, 15))

    assert added.status_code == 201, added.text
    assert await _dates_in(ledger.everyday_id) == [date(2026, 3, 15)]


async def test_a_link_waiting_for_its_bank_account_to_be_chosen_again_still_refuses_and_other_accounts_take_any_day(client):
    """Everyday stays linked while it waits in Choose bank account, and unlinked Savings takes 12 July"""
    ledger = await _ledger(client)
    await _commit_link(ledger, ledger.everyday_id, state=BankLinkState.CHOOSE_ACCOUNT)

    everyday = await _add(client, ledger, ledger.everyday_id, date(2026, 7, 12))
    savings = await _add(client, ledger, ledger.savings_id, date(2026, 7, 12))

    assert everyday.status_code == 422, everyday.text
    assert everyday.json()["detail"] == SUPPLIED
    assert savings.status_code == 201, savings.text


async def test_a_manual_transaction_waits_for_a_link_being_made_and_is_then_refused(client):
    """A link holding Everyday as the link request does commits first, and the 12 July Coffee then finds it"""
    ledger = await _ledger(client)
    connection = await _commit_listed_connection(ledger.user_id)

    requests: list[asyncio.Task] = []
    try:
        async with TestSession() as linking:
            await linking.execute(select(Account.id).where(Account.id == uuid.UUID(ledger.everyday_id)).with_for_update(key_share=True))
            account = await linking.get_one(Account, uuid.UUID(ledger.everyday_id))
            link = _build_bank_link(account, connection)
            link.import_start = IMPORT_START
            link.checkpoint = IMPORT_START - timedelta(days=1)
            linking.add(link)
            await linking.flush()
            linking_pid = await linking.scalar(select(func.pg_backend_pid()))
            requests.append(asyncio.create_task(_add(client, ledger, ledger.everyday_id, date(2026, 7, 12))))
            await _wait_until_waiting_on(linking_pid, requests[0])
            await linking.commit()
        added = await asyncio.wait_for(requests[0], 10)
    finally:
        await _cancel_unfinished(requests)

    assert added.status_code == 422, added.text
    assert added.json()["detail"] == SUPPLIED
    assert await _dates_in(ledger.everyday_id) == []


async def test_a_manual_transaction_inside_the_range_saves_after_unlinking(client):
    """Once Everyday is unlinked, a day a month after today takes a manual Coffee"""
    ledger = await _ledger(client)
    await _commit_link(ledger, ledger.everyday_id)
    await _unlink(client, ledger, ledger.everyday_id)

    added = await _add(client, ledger, ledger.everyday_id, LATER)

    assert added.status_code == 201, added.text
    assert await _dates_in(ledger.everyday_id) == [LATER]
