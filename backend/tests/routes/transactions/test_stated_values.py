"""Changing a property or vehicle account's history keeps the values entered after the change."""

import asyncio
import importlib
from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text, update

from app.models.transaction import Transaction
from app.services.transactions.stated_values import lock_stated_values
from app.utils.money import MAX_MINOR_UNITS
from tests.conftest import TestSession
from tests.routes.support.lock_helpers import _wait_until_waiting_on
from tests.routes.transactions._helpers import (
    _create_account,
    _create_transaction,
    _get_system_category_id,
    _setup_user_with_deps,
)

BELOW_ZERO = "House would be worth less than zero"
AFTER_TODAY = "A property or vehicle's value can't change on a date after today"

JANUARY, MARCH, MAY = "2026-01-10", "2026-03-10", "2026-05-10"


async def _create_house(client, headers):
    """Create a house valued at 650,000 in January, 680,000 in March and 700,000 in May, and return the ids"""
    house_id = (await _create_account(client, headers, account_type="property", name="House")).json()["id"]
    category_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    txn_ids = []
    for dt, amount in ((JANUARY, 650_000_00), (MARCH, 30_000_00), (MAY, 20_000_00)):
        resp = await _create_transaction(client, headers, house_id, category_id, dt=dt, amount=amount)
        assert resp.status_code == 201, resp.text
        txn_ids.append(resp.json()["id"])
    return house_id, category_id, txn_ids


async def _history(client, headers, account_id):
    """Return each day and amount recorded in an account, oldest first"""
    transactions = (await client.get("/transactions", params={"account_id": account_id}, headers=headers)).json()
    return sorted((txn["dt"], txn["amount"]) for txn in transactions)


async def _value(client, headers, account_id):
    """Return what the account is worth today"""
    return (await client.get(f"/accounts/{account_id}", headers=headers)).json()["current_balance"]


async def _patch(client, headers, txn_id, **changes):
    """Edit one transaction"""
    return await client.patch(f"/transactions/{txn_id}", json=changes, headers=headers)


async def test_correcting_an_older_value_change_keeps_the_later_values(client):
    """A house corrected to 600,000 in January is still worth 680,000 in March and 700,000 today."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (january, _, _) = await _create_house(client, headers)

    resp = await _patch(client, headers, january, amount=600_000_00)

    assert resp.status_code == 200
    assert await _history(client, headers, house_id) == [(JANUARY, 600_000_00), (MARCH, 80_000_00), (MAY, 20_000_00)]
    assert await _value(client, headers, house_id) == 700_000_00


async def test_correcting_the_latest_value_change_changes_todays_value(client):
    """Nothing was entered after it, so today's value follows the correction."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (_, _, may) = await _create_house(client, headers)

    assert (await _patch(client, headers, may, amount=5_000_00)).status_code == 200

    assert await _value(client, headers, house_id) == 685_000_00


@pytest.mark.parametrize("bulk", [False, True])
async def test_deleting_an_older_value_change_keeps_the_later_values(client, bulk):
    """Without March's value, May's change takes the house from 650,000 straight to 700,000."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (_, march, _) = await _create_house(client, headers)

    if bulk:
        resp = await client.post("/transactions/bulk/delete", json={"transaction_ids": [march]}, headers=headers)
    else:
        resp = await client.delete(f"/transactions/{march}", headers=headers)

    assert resp.is_success, resp.text
    assert await _history(client, headers, house_id) == [(JANUARY, 650_000_00), (MAY, 50_000_00)]
    assert await _value(client, headers, house_id) == 700_000_00


async def test_moving_a_value_change_past_another_keeps_the_values_stated(client):
    """March's 680,000 moved to June becomes the latest value entered, so the house is worth 680,000 today."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (_, march, _) = await _create_house(client, headers)

    assert (await _patch(client, headers, march, dt="2026-06-10")).status_code == 200

    assert await _history(client, headers, house_id) == [(JANUARY, 650_000_00), (MAY, 50_000_00), ("2026-06-10", -20_000_00)]
    assert await _value(client, headers, house_id) == 680_000_00


async def test_moving_a_value_change_to_another_account_keeps_the_later_values(client):
    """The opening value moved to checking leaves the house's later values as entered."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    house_id, _, (january, _, _) = await _create_house(client, headers)

    assert (await _patch(client, headers, january, account_id=checking_id)).status_code == 200

    assert await _history(client, headers, house_id) == [(MARCH, 680_000_00), (MAY, 20_000_00)]
    assert await _history(client, headers, checking_id) == [(JANUARY, 650_000_00)]


async def test_adding_a_value_change_in_the_past_keeps_the_later_values(client):
    """A change of 10,000 added in February is taken up by March's."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, category_id, _ = await _create_house(client, headers)

    resp = await _create_transaction(client, headers, house_id, category_id, dt="2026-02-10", amount=10_000_00)

    assert resp.status_code == 201
    assert await _history(client, headers, house_id) == [
        (JANUARY, 650_000_00),
        ("2026-02-10", 10_000_00),
        (MARCH, 20_000_00),
        (MAY, 20_000_00),
    ]


async def test_a_change_taking_the_value_below_zero_is_refused(client):
    """A single edit, a bulk edit and a new change that take the house below zero all leave it as it was."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, category_id, (january, _, _) = await _create_house(client, headers)
    before = await _history(client, headers, house_id)

    refusals = [
        await _patch(client, headers, january, amount=-650_000_00),
        await client.patch("/transactions/bulk", json={"transaction_ids": [january], "direction": "debit"}, headers=headers),
        await _create_transaction(client, headers, house_id, category_id, dt="2026-02-10", amount=-650_000_01),
    ]

    assert [(resp.status_code, resp.json()["detail"]) for resp in refusals] == [(422, BELOW_ZERO)] * 3
    assert await _history(client, headers, house_id) == before


def _freeze_users_evening(freeze_now):
    """Hold the date check at 10 pm on 15 June for the user, already 16 June in UTC"""
    evening = datetime(2026, 6, 15, 22, 0, tzinfo=ZoneInfo("America/Toronto"))
    freeze_now(importlib.import_module("app.services.transactions.validation"), evening)


async def test_a_value_change_after_today_is_refused(client, freeze_now):
    """A change can't be added on, or moved to, a later day, where it would count on top of today's value."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    house_id, category_id, (january, _, _) = await _create_house(client, headers)
    _freeze_users_evening(freeze_now)
    tomorrow = "2026-06-16"

    refusals = [
        await _patch(client, headers, january, dt=tomorrow),
        await client.patch("/transactions/bulk", json={"transaction_ids": [january], "dt": tomorrow}, headers=headers),
        await _create_transaction(client, headers, house_id, category_id, dt=tomorrow, amount=1_00),
    ]
    elsewhere = await _create_transaction(client, headers, checking_id, category_id, dt=tomorrow, amount=1_00)

    assert [(resp.status_code, resp.json()["detail"]) for resp in refusals] == [(422, AFTER_TODAY)] * 3
    assert elsewhere.status_code == 201


async def test_a_value_change_today_is_accepted(client, freeze_now):
    """The user's own day still takes a change, added or moved there."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, category_id, (_, march, may) = await _create_house(client, headers)
    _freeze_users_evening(freeze_now)
    today = "2026-06-15"

    responses = [
        await _patch(client, headers, may, dt=today),
        await client.patch("/transactions/bulk", json={"transaction_ids": [march], "dt": today}, headers=headers),
        await _create_transaction(client, headers, house_id, category_id, dt=today, amount=1_00),
    ]

    assert [resp.status_code for resp in responses] == [200, 200, 201]


@pytest.mark.parametrize("bulk", [False, True])
async def test_a_value_change_already_dated_later_can_still_have_its_note_edited(client, freeze_now, bulk):
    """One saved before later dates were refused keeps its date, so an edit leaving the date alone goes through."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, category_id, _ = await _create_house(client, headers)
    later = (await _create_transaction(client, headers, house_id, category_id, dt="2026-06-16", amount=1_00)).json()["id"]
    _freeze_users_evening(freeze_now)

    if bulk:
        resp = await client.patch("/transactions/bulk", json={"transaction_ids": [later], "notes": "Reassessed"}, headers=headers)
    else:
        resp = await _patch(client, headers, later, notes="Reassessed")

    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize("bulk", [False, True])
async def test_moving_an_adjustment_into_a_house_keeps_the_later_values(client, bulk):
    """An adjustment filed in checking by mistake is taken up by March's change once moved to the house."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    house_id, category_id, _ = await _create_house(client, headers)
    misfiled = await _create_transaction(client, headers, checking_id, category_id, dt="2026-02-10", amount=10_000_00)
    txn_id = misfiled.json()["id"]

    if bulk:
        resp = await client.patch("/transactions/bulk", json={"transaction_ids": [txn_id], "account_id": house_id}, headers=headers)
    else:
        resp = await _patch(client, headers, txn_id, account_id=house_id)

    assert resp.status_code == 200, resp.text
    assert await _history(client, headers, house_id) == [
        (JANUARY, 650_000_00),
        ("2026-02-10", 10_000_00),
        (MARCH, 20_000_00),
        (MAY, 20_000_00),
    ]


async def test_reversing_neighbouring_value_changes_together_reverses_each(client):
    """Two rises turned into falls at once each keep their own amount, so neither takes up the other's change."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (_, march, may) = await _create_house(client, headers)

    resp = await client.patch("/transactions/bulk", json={"transaction_ids": [march, may], "direction": "debit"}, headers=headers)

    assert resp.status_code == 200, resp.text
    assert await _history(client, headers, house_id) == [(JANUARY, 650_000_00), (MARCH, -30_000_00), (MAY, -20_000_00)]
    assert await _value(client, headers, house_id) == 600_000_00


async def test_one_direction_over_a_rise_and_a_fall_keeps_both_amounts(client):
    """The fall already points the chosen way, so it stays a fall instead of taking up the rise's change."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (_, march, may) = await _create_house(client, headers)
    assert (await _patch(client, headers, may, amount=-20_000_00)).status_code == 200

    resp = await client.patch("/transactions/bulk", json={"transaction_ids": [march, may], "direction": "debit"}, headers=headers)

    assert resp.status_code == 200, resp.text
    assert await _history(client, headers, house_id) == [(JANUARY, 650_000_00), (MARCH, -30_000_00), (MAY, -20_000_00)]
    assert await _value(client, headers, house_id) == 600_000_00


async def test_a_value_already_below_zero_does_not_block_correcting_another(client):
    """An old import could leave January below zero, so only a value the edit states is refused."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, _, (january, march, _) = await _create_house(client, headers)
    async with TestSession() as session:
        await session.execute(update(Transaction).where(Transaction.id == UUID(january)).values(amount=-10_000_00))
        await session.commit()

    assert (await _patch(client, headers, march, amount=50_000_00)).status_code == 200

    assert await _history(client, headers, house_id) == [(JANUARY, -10_000_00), (MARCH, 50_000_00), (MAY, 0)]


async def test_a_correction_past_what_an_account_can_hold_is_refused(client):
    """The largest amount on top of January's value is refused in a sentence calling it a value."""
    headers, _, _ = await _setup_user_with_deps(client)
    _, _, (_, march, _) = await _create_house(client, headers)

    resp = await _patch(client, headers, march, amount=MAX_MINOR_UNITS)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "House would end up with a larger value than an account can hold"


async def test_two_values_on_one_day_follow_the_order_they_were_entered(client):
    """Correcting the first of a day's two values keeps the second, entered after it, whatever their ids."""
    headers, _, _ = await _setup_user_with_deps(client)
    house_id, category_id, _ = await _create_house(client, headers)
    first, second = [
        (await _create_transaction(client, headers, house_id, category_id, dt="2026-06-10", amount=amount)).json()["id"]
        for amount in (5_000_00, 7_000_00)
    ]
    ids_against_entry_order = {first: str(UUID(int=2**128 - 1)), second: str(UUID(int=1))}
    async with TestSession() as session:
        for old_id, new_id in ids_against_entry_order.items():
            await session.execute(update(Transaction).where(Transaction.id == UUID(old_id)).values(id=UUID(new_id)))
        await session.commit()
    first, second = ids_against_entry_order.values()

    assert (await _patch(client, headers, first, amount=1_000_00)).status_code == 200

    kept = await client.get(f"/transactions/{second}", headers=headers)
    assert kept.json()["amount"] == 11_000_00
    assert await _value(client, headers, house_id) == 712_000_00


async def test_spending_an_import_once_saved_keeps_its_amount(client):
    """A purchase in the house's history from before imports were refused isn't rewritten by a correction."""
    headers, checking_id, groceries_id = await _setup_user_with_deps(client)
    house_id, _, (january, _, _) = await _create_house(client, headers)
    spent = await _create_transaction(client, headers, checking_id, groceries_id, dt="2026-02-10", amount=-50_00)
    async with TestSession() as session:
        await session.execute(update(Transaction).where(Transaction.id == UUID(spent.json()["id"])).values(account_id=UUID(house_id)))
        await session.commit()

    assert (await _patch(client, headers, january, amount=600_000_00)).status_code == 200

    assert await _history(client, headers, house_id) == [
        (JANUARY, 600_000_00),
        ("2026-02-10", -50_00),
        (MARCH, 80_000_00),
        (MAY, 20_000_00),
    ]


@pytest.mark.parametrize("write", ["value update", "add", "edit", "move in", "delete", "bulk edit", "bulk move in", "bulk delete"])
async def test_a_change_to_the_history_waits_for_the_one_before_it(client, write):
    """Each change can rewrite the ones after it, so a second one waits instead of working from old amounts."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    house_id, category_id, (january, march, _) = await _create_house(client, headers)
    misfiled = (await _create_transaction(client, headers, checking_id, category_id, dt="2026-02-10", amount=1_00)).json()["id"]
    move = {"transaction_ids": [misfiled], "account_id": house_id}
    requests = {
        "value update": lambda: client.post(f"/accounts/{house_id}/value", json={"value": 710_000_00}, headers=headers),
        "move in": lambda: _patch(client, headers, misfiled, account_id=house_id),
        "bulk move in": lambda: client.patch("/transactions/bulk", json=move, headers=headers),
        "add": lambda: _create_transaction(client, headers, house_id, category_id, dt="2026-02-10", amount=1_00),
        "edit": lambda: _patch(client, headers, january, amount=600_000_00),
        "delete": lambda: client.delete(f"/transactions/{march}", headers=headers),
        "bulk edit": lambda: client.patch("/transactions/bulk", json={"transaction_ids": [march], "dt": "2026-04-10"}, headers=headers),
        "bulk delete": lambda: client.post("/transactions/bulk/delete", json={"transaction_ids": [march]}, headers=headers),
    }

    async with TestSession() as holding:
        await lock_stated_values(holding, account_ids=[UUID(house_id)])
        pid = await holding.scalar(text("SELECT pg_backend_pid()"))
        request = asyncio.create_task(requests[write]())
        await _wait_until_waiting_on(pid, request)
        await holding.commit()

    assert (await request).is_success
    assert await _value(client, headers, house_id) == (710_000_00 if write == "value update" else 700_000_00)


async def test_an_account_that_holds_money_still_follows_its_older_transactions(client):
    """Correcting an adjustment in checking changes its later balances, as it always has."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    category_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    first = (await _create_transaction(client, headers, checking_id, category_id, dt=JANUARY, amount=100_00)).json()["id"]
    await _create_transaction(client, headers, checking_id, category_id, dt=MARCH, amount=50_00)

    assert (await _patch(client, headers, first, amount=20_00)).status_code == 200

    assert await _history(client, headers, checking_id) == [(JANUARY, 20_00), (MARCH, 50_00)]
    assert await _value(client, headers, checking_id) == 70_00
