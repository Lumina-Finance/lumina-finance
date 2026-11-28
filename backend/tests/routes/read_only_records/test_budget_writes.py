"""What the budget routes do with a budget the installed check keeps read-only, as its currency is another than the user's main one

Each budget says why it is read-only. Nothing on it changes and no new period starts, while every one
can be archived, unarchived or deleted
"""

import importlib
from datetime import UTC, date, datetime

import pytest
import sqlalchemy as sa

from app.models.budget import Budget
from app.utils import date_window
from tests.conftest import TestSession
from tests.routes.base_budgets._helpers import _create_base_budget, _create_budget_instance, _create_category
from tests.routes.read_only_records._helpers import _sign_up_holding_usd
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, refuse_other_currencies
from tests.routes.support.group_helpers import create_group, seed_group_base_budget, seed_group_category

ROUTER = importlib.import_module("app.routes.base_budgets.router")

# 4 May 2026, so a monthly budget started on 1 April has an April and a May period
FROZEN_MOMENT = datetime(2026, 5, 4, 16, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def frozen_clock(freeze_now) -> None:
    """Fix the clocks the periods are counted to and the date window is counted from"""
    _freeze(freeze_now, FROZEN_MOMENT)


def _freeze(freeze_now, moment: datetime) -> None:
    """Set the clocks the periods are counted to and the date window is counted from to the moment"""
    freeze_now(ROUTER, moment)
    freeze_now(date_window, moment)


async def _new_budget(client, headers, name: str = "Travel", currency: str = "USD", recurs: bool = True, **fields) -> str:
    """Create a monthly $1,000 budget from 1 April, recurring and in US dollars unless told otherwise, and return its id"""
    created = await _create_base_budget(
        client,
        headers,
        category_ids=[await _create_category(client, headers, name=f"{name} spending")],
        name=name,
        currency=currency,
        recurs=recurs,
        period_start="2026-04-01",
        overall_limit=100_000,
        **fields,
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


async def _periods() -> list[tuple[str, int]]:
    """Return each stored budget period's start and limit, oldest first"""
    async with TestSession() as session:
        rows = await session.execute(sa.select(Budget.period_start, Budget.overall_limit).order_by(Budget.period_start))
    return [(period_start.isoformat(), overall_limit) for period_start, overall_limit in rows]


async def _period_id(period_start: str) -> str:
    """Return the id of the stored period starting on the day"""
    async with TestSession() as session:
        return str(await session.scalar(sa.select(Budget.id).where(Budget.period_start == date.fromisoformat(period_start))))


async def _remove_periods(client, headers, *period_starts: str) -> None:
    """Delete the stored periods starting on the days, before any check is installed"""
    for period_start in period_starts:
        removed = await client.delete(f"/budgets/{await _period_id(period_start)}", headers=headers)
        assert removed.status_code == 204, removed.text


async def test_list_says_why_only_a_personal_budget_in_another_currency_is_read_only(client):
    """A group's US budget and a Canadian one can change"""
    headers = await _sign_up_holding_usd(client)
    group_id = await create_group(client, headers)
    await _new_budget(client, headers)
    await seed_group_base_budget(
        client,
        headers,
        group_id,
        [await seed_group_category(client, headers, group_id, name="Joint spending")],
        name="Joint",
        currency="USD",
        recurs=True,
        period_start=date(2026, 4, 1),
        overall_limit=100_000,
    )
    await _new_budget(client, headers, "Groceries", currency="CAD")
    refuse_other_currencies()

    listed = await client.get("/base-budgets", headers=headers)

    assert listed.status_code == 200, listed.text
    assert {row["name"]: row["read_only_reason"] for row in listed.json()} == {"Travel": ALLOWANCE_REASON, "Joint": None, "Groceries": None}
    # The seeded group budget is counted to the frozen 4 May like the others, so each has an April and a May period
    assert await _periods() == [("2026-04-01", 100_000)] * 3 + [("2026-05-01", 100_000)] * 3


async def test_edit_read_only_budget_is_refused_and_changes_nothing(client):
    """The name stays as it was"""
    headers = await _sign_up_holding_usd(client)
    budget_id = await _new_budget(client, headers, name="Travel")
    refuse_other_currencies()

    response = await client.patch(f"/base-budgets/{budget_id}", json={"name": "Holiday"}, headers=headers)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == ALLOWANCE_REASON
    assert (await client.get(f"/base-budgets/{budget_id}", headers=headers)).json()["name"] == "Travel"


async def test_edit_period_limit_of_a_read_only_budget_is_refused_and_changes_nothing(client):
    """May's limit stays $1,000"""
    headers = await _sign_up_holding_usd(client)
    await _new_budget(client, headers)
    may_id = await _period_id("2026-05-01")
    refuse_other_currencies()

    response = await client.patch(f"/budgets/{may_id}", json={"overall_limit": 120_000}, headers=headers)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == ALLOWANCE_REASON
    assert await _periods() == [("2026-04-01", 100_000), ("2026-05-01", 100_000)]


async def test_delete_period_of_a_read_only_budget_is_refused_and_keeps_it(client):
    """Removing one period changes the budget's history, unlike deleting the whole budget"""
    headers = await _sign_up_holding_usd(client)
    await _new_budget(client, headers)
    april_id = await _period_id("2026-04-01")
    refuse_other_currencies()

    response = await client.delete(f"/budgets/{april_id}", headers=headers)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == ALLOWANCE_REASON
    assert await _periods() == [("2026-04-01", 100_000), ("2026-05-01", 100_000)]


async def test_read_only_budget_refuses_its_scheduled_period(client):
    """May hasn't been started yet, and even the period the schedule starts next, at April's limit, is refused"""
    headers = await _sign_up_holding_usd(client)
    budget_id = await _new_budget(client, headers)
    await _remove_periods(client, headers, "2026-05-01")
    refuse_other_currencies()

    response = await _create_budget_instance(client, headers, budget_id, period_start="2026-05-01", overall_limit=100_000)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == ALLOWANCE_REASON
    assert await _periods() == [("2026-04-01", 100_000)]


async def test_unarchiving_a_read_only_budget_starts_no_period(client, freeze_now):
    """Unarchived on 4 June, the budget comes back with April and May only, while a writable one would start June"""
    headers = await _sign_up_holding_usd(client)
    budget_id = await _new_budget(client, headers)
    refuse_other_currencies()
    archived = await client.patch(f"/base-budgets/{budget_id}", json={"is_archived": True}, headers=headers)
    assert archived.status_code == 200, archived.text
    _freeze(freeze_now, datetime(2026, 6, 4, 16, 0, tzinfo=UTC))

    response = await client.patch(f"/base-budgets/{budget_id}", json={"is_archived": False}, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["is_archived"] is False
    assert await _periods() == [("2026-04-01", 100_000), ("2026-05-01", 100_000)]


async def test_archive_and_delete_read_only_budget_go_through(client):
    """The budget can be put away, and then deleted with its periods"""
    headers = await _sign_up_holding_usd(client)
    budget_id = await _new_budget(client, headers)
    refuse_other_currencies()

    archived = await client.patch(f"/base-budgets/{budget_id}", json={"is_archived": True}, headers=headers)
    deleted = await client.delete(f"/base-budgets/{budget_id}", headers=headers)

    assert archived.status_code == 200, archived.text
    assert archived.json()["is_archived"] is True
    assert deleted.status_code == 204, deleted.text
    assert (await client.get("/base-budgets", headers=headers)).json() == []
