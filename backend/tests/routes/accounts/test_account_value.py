"""Updating what a property or vehicle account is worth, recorded as a balance adjustment for the difference."""

import asyncio
import importlib
from datetime import date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import delete, select, text, update

from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services.accounts.snapshots import lock_account_snapshots, recompute_account_snapshots
from tests.conftest import TestSession
from tests.routes.accounts._account_helpers import _create_second_user
from tests.routes.support import _create_account, _create_user, _get_auth_header, _record_starting_balance
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, limit_stored_transactions
from tests.routes.support.group_helpers import add_partner, seed_shared_account
from tests.routes.support.lock_helpers import _wait_until_waiting_on

# The zone every test signup stores. Its evening is already the next day in UTC
USER_TZ = "America/Toronto"


async def _create_asset(client, headers, value=650_000_00, account_type="property"):
    """Create a property or vehicle account worth the value given, and return its id"""
    account_id = (await _create_account(client, headers, account_type=account_type, name="House")).json()["id"]
    if value:
        assert (await _record_starting_balance(client, headers, account_id, value)).status_code == 200
    return account_id


async def _update_value(client, headers, account_id, value):
    """Set what an account is worth with the route API"""
    return await client.post(f"/accounts/{account_id}/value", json={"value": value}, headers=headers)


async def _adjustments(account_id):
    """Return an account's transactions with their category names, in the order they were recorded"""
    async with TestSession() as session:
        rows = await session.execute(
            select(Transaction, Category.name)
            .join(Category, Transaction.category_id == Category.id)
            .where(Transaction.account_id == UUID(account_id))
            .order_by(Transaction.created_at),
        )
        return rows.all()


@pytest.mark.parametrize(
    ("account_type", "before", "after", "difference"),
    [("property", 650_000_00, 680_000_00, 30_000_00), ("vehicle", 30_000_00, 18_000_00, -12_000_00)],
)
async def test_update_value_records_the_difference_as_a_balance_adjustment(client, account_type, before, after, difference):
    """A house rising 30,000 and a car falling 12,000 each record that difference and show the new value."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers, before, account_type)

    resp = await _update_value(client, headers, account_id, after)

    assert resp.status_code == 200
    assert resp.json()["current_balance"] == after
    txn, category_name = (await _adjustments(account_id))[-1]
    assert (txn.amount, txn.notes, txn.currency, category_name) == (difference, "Value updated", "CAD", "Balance Adjustment")


async def test_update_value_dates_the_adjustment_on_the_users_day(client, freeze_now):
    """A value updated late in the user's evening is dated their day, not UTC's."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers, 0)
    evening = datetime(2026, 6, 15, 22, 0, tzinfo=ZoneInfo(USER_TZ))
    freeze_now(importlib.import_module("app.routes.accounts.value_helpers"), evening)

    resp = await _update_value(client, headers, account_id, 650_000_00)

    assert resp.status_code == 200
    assert [txn.dt for txn, _ in await _adjustments(account_id)] == [date(2026, 6, 15)]


async def test_update_value_refuses_someone_elses_account(client):
    """A house someone shares with the user is refused saying why, even at the highest level they can give."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await seed_shared_account(client, await add_partner(client, headers), headers, level="admin", account_type="property")

    resp = await _update_value(client, headers, account_id, 1_00)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Values can only be updated on your own accounts"
    assert await _adjustments(account_id) == []


async def test_update_value_to_the_current_value_records_nothing(client):
    """The same value again adds no transaction, so it goes through even with no transaction left to add."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)
    limit_stored_transactions(1)

    with client.expecting_no_change():
        resp = await _update_value(client, headers, account_id, 650_000_00)

    assert resp.status_code == 200
    assert len(await _adjustments(account_id)) == 1


async def test_update_value_accepts_zero_and_refuses_less(client):
    """A written-off car is worth zero, and a value below zero is refused."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers, 30_000_00, "vehicle")

    refused = await _update_value(client, headers, account_id, -1)
    written_off = await _update_value(client, headers, account_id, 0)

    assert refused.status_code == 422
    assert (written_off.status_code, written_off.json()["current_balance"]) == (200, 0)


async def test_update_value_refuses_an_account_that_holds_money(client):
    """A checking account's balance changes through its transactions, so it has no value to update."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers, 100_00, "checking")

    resp = await _update_value(client, headers, account_id, 200_00)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Only property and vehicle accounts have a value to update"
    assert len(await _adjustments(account_id)) == 1


async def test_update_value_refuses_an_archived_account(client):
    """An archived house takes no new history."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)
    assert (await client.patch(f"/accounts/{account_id}", json={"is_archived": True}, headers=headers)).status_code == 200

    resp = await _update_value(client, headers, account_id, 680_000_00)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Account is archived"


async def test_update_value_refuses_more_than_an_account_can_hold(client):
    """A value past the largest one stored is refused in a sentence calling it a value."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)

    resp = await _update_value(client, headers, account_id, 2**63)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "House would end up with a larger value than an account can hold"


async def test_update_value_on_another_users_account_returns_404(client):
    """Another user's house is not found and keeps its value."""
    account_id = await _create_asset(client, _get_auth_header(await _create_user(client)))
    other_headers = _get_auth_header(await _create_second_user(client))

    resp = await _update_value(client, other_headers, account_id, 1_00)

    assert resp.status_code == 404
    assert len(await _adjustments(account_id)) == 1


async def test_update_value_refused_by_the_allowance_check_records_nothing(client):
    """A user holding all the transactions the server allows is told why, and the value stays."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)
    limit_stored_transactions(1)

    resp = await _update_value(client, headers, account_id, 680_000_00)

    assert resp.status_code == 403
    assert resp.json()["detail"] == ALLOWANCE_REASON
    assert len(await _adjustments(account_id)) == 1


async def test_two_updates_at_once_end_on_the_value_entered(client):
    """The second of two equal updates sees the first one's value, so the difference isn't recorded twice."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)

    async with TestSession() as holding:
        await holding.execute(select(Account.id).where(Account.id == UUID(account_id)).with_for_update())
        pid = await holding.scalar(text("SELECT pg_backend_pid()"))
        requests = asyncio.gather(*(_update_value(client, headers, account_id, 680_000_00) for _ in range(2)))
        await _wait_until_waiting_on(pid, requests, waiters=2)
        await holding.commit()
    responses = await requests

    assert [resp.status_code for resp in responses] == [200, 200]
    assert [txn.amount for txn, _ in await _adjustments(account_id)] == [650_000_00, 30_000_00]


async def test_update_value_waits_for_a_balance_still_being_rebuilt(client):
    """An amount changed by a write that locks no account row, still saving, is counted once that write commits."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)
    opening, _ = (await _adjustments(account_id))[0]

    async with TestSession() as saving:
        await lock_account_snapshots(saving, [UUID(account_id)])
        await saving.execute(update(Transaction).where(Transaction.id == opening.id).values(amount=600_000_00))
        await recompute_account_snapshots(saving, {UUID(account_id): opening.dt})
        pid = await saving.scalar(text("SELECT pg_backend_pid()"))
        request = asyncio.create_task(_update_value(client, headers, account_id, 680_000_00))
        await _wait_until_waiting_on(pid, request)
        await saving.commit()
    resp = await request

    assert resp.json()["current_balance"] == 680_000_00
    assert [txn.amount for txn, _ in await _adjustments(account_id)] == [600_000_00, 80_000_00]


async def test_update_value_on_an_account_deleted_while_waiting_returns_404(client):
    """A deletion that lands first leaves the account not found rather than failing the request."""
    headers = _get_auth_header(await _create_user(client))
    account_id = await _create_asset(client, headers)

    async with TestSession() as deleting:
        await deleting.execute(delete(Account).where(Account.id == UUID(account_id)))
        pid = await deleting.scalar(text("SELECT pg_backend_pid()"))
        request = asyncio.create_task(_update_value(client, headers, account_id, 680_000_00))
        await _wait_until_waiting_on(pid, request)
        await deleting.commit()

    assert (await request).status_code == 404


async def test_starting_value_below_zero_is_refused(client):
    """A house can't start below zero, while a checking account can start overdrawn."""
    headers = _get_auth_header(await _create_user(client))
    house_id = await _create_asset(client, headers, 0)

    resp = await _record_starting_balance(client, headers, house_id, -100_00)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "House would be worth less than zero"
    assert await _adjustments(house_id) == []
