"""What someone a budget is shared with can do to it and its periods, at each level their access can have"""

import asyncio
from datetime import UTC, date, datetime
from uuid import UUID

import pytest
from sqlalchemy import text, update

from app.models.budget import BaseBudget
from app.models.user import User
from tests.conftest import TestSession
from tests.routes.base_budgets._helpers import _create_budget_instance
from tests.routes.support.group_helpers import (
    BASE_BUDGET_ROUTES,
    promote_member,
    seed_account,
    seed_base_budget,
    setup_group_with_member,
    share_base_budget,
)
from tests.routes.support.lock_helpers import _wait_until_waiting_on
from tests.routes.support.transaction_helpers import _create_transaction, _get_system_category_id

_REFUSED = (403, "Insufficient permissions")
_NOT_NEXT = "Only a budget's owner can add a period other than the next one in its schedule"
_ON_1_JUNE = datetime(2026, 6, 1, 16, 0, tzinfo=UTC)


@pytest.fixture
async def shared(client):
    """Seed an owner, a member of their group and a budget with one period

    Returns:
        Tuple of (owner_headers, member_headers, member_id, budget_id, period_id)
    """
    owner_headers, member_headers, member_id, group_id = await setup_group_with_member(client)

    # Running the group gives no access to what its members own, so this changes no answer below
    await promote_member(group_id, member_id)
    category_id = await _get_system_category_id(client, owner_headers)
    budget_id = await seed_base_budget(client, owner_headers, [category_id], name="Family Budget")
    period = await _create_budget_instance(client, owner_headers, budget_id)
    assert period.status_code == 201, period.text
    return owner_headers, member_headers, member_id, budget_id, period.json()["id"]


def _edits(budget_id: str, period_id: str) -> list[tuple]:
    """Return the changes write access allows, to a budget's name and a period's limit"""
    return [
        ("PATCH", f"/base-budgets/{budget_id}", {"name": "Renamed"}),
        ("PATCH", f"/budgets/{period_id}", {"overall_limit": 70000}),
    ]


def _owner_changes(budget_id: str, period_id: str, category_ids: list[str]) -> list[tuple]:
    """Return every change deciding which of the owner's spending a budget shows, deleting the period last"""
    return [
        ("PATCH", f"/base-budgets/{budget_id}", {"category_ids": category_ids}),
        ("PATCH", f"/base-budgets/{budget_id}", {"name": "Family Budget", "recurs": True}),
        ("POST", f"/base-budgets/{budget_id}/budgets", {"period_start": "2026-02-01", "overall_limit": 50000}),
        ("PATCH", f"/base-budgets/{budget_id}", {"is_archived": True}),
        ("PATCH", f"/base-budgets/{budget_id}", {"is_archived": False}),
        ("DELETE", f"/budgets/{period_id}", None),
    ]


async def _two_category_ids(client, headers) -> list[str]:
    """Return the category the budget tracks and one it doesn't"""
    return [await _get_system_category_id(client, headers), await _get_system_category_id(client, headers, name="Rent")]


async def _answers(client, headers, requests) -> list[tuple[int, str | None]]:
    """Send each request and return its status, with the reason when refused"""
    answers = []
    for method, path, body in requests:
        resp = await client.request(method, path, json=body, headers=headers)
        answers.append((resp.status_code, resp.json()["detail"] if resp.status_code >= 400 else None))
    return answers


async def test_a_budget_not_shared_is_not_found_even_for_a_group_admin(client, shared):
    """An admin of the owner's group can't open, change, delete or list a budget the owner hasn't shared with them"""
    _, headers, _, budget_id, period_id = shared
    requests = [
        ("GET", f"/base-budgets/{budget_id}", None),
        ("GET", f"/budgets/{period_id}", None),
        *_edits(budget_id, period_id),
        ("POST", f"/base-budgets/{budget_id}/budgets", {"period_start": "2026-02-01", "overall_limit": 50000}),
        ("DELETE", f"/budgets/{period_id}", None),
        ("DELETE", f"/base-budgets/{budget_id}", None),
    ]

    answers = await _answers(client, headers, requests)

    assert set(answers) == {(404, "Budget not found")}
    assert (await client.get("/base-budgets", headers=headers)).json() == []
    assert (await client.get("/budgets", headers=headers)).json() == []


@pytest.mark.parametrize("level", ["read", "write"])
async def test_every_level_reads_a_shared_budget_and_its_periods(client, shared, level):
    """The member sees the budget and its period wherever the owner does, naming no group"""
    owner_headers, headers, member_id, budget_id, period_id = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)

    for path in (f"/base-budgets/{budget_id}", f"/budgets/{period_id}", "/base-budgets", "/budgets"):
        seen = await client.get(path, headers=headers)
        assert seen.status_code == 200, path
        assert seen.json() == (await client.get(path, headers=owner_headers)).json(), path
    assert (await client.get(f"/base-budgets/{budget_id}", headers=headers)).json()["group_id"] is None


@pytest.mark.parametrize(("level", "expected"), [("read", [_REFUSED] * 2), ("write", [(200, None)] * 2)])
async def test_only_write_access_changes_a_shared_budgets_name_and_limits(client, shared, level, expected):
    """Renaming the budget and changing a period's limit take write access"""
    owner_headers, headers, member_id, budget_id, period_id = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)

    assert await _answers(client, headers, _edits(budget_id, period_id)) == expected


async def test_write_access_never_shows_more_of_the_owners_spending(client, shared):
    """Ana shares Groceries for March with Ben. He can't add her rent or her February to it, and she still can"""
    owner_headers, headers, member_id, budget_id, period_id = shared
    category_ids = await _two_category_ids(client, owner_headers)
    account_id = await seed_account(client, owner_headers)
    for day, category_id in (("2026-03-05", category_ids[1]), ("2026-02-05", category_ids[0])):
        spent = await _create_transaction(client, owner_headers, account_id, category_id, dt=day)
        assert spent.status_code == 201, spent.text
    await share_base_budget(owner_headers, budget_id, member_id, "write")
    changes = _owner_changes(budget_id, period_id, category_ids)
    shown = (await client.get(f"/base-budgets/{budget_id}/utilizations", headers=headers)).json()

    answers = await _answers(client, headers, changes)

    setup = (403, "Only a budget's owner can change its categories, whether it repeats or whether it's archived")
    adding = (403, _NOT_NEXT)
    deleting = (403, "Only a budget's owner can delete its periods")
    assert answers == [setup, setup, adding, setup, setup, deleting], "Ben's changes"
    assert [period["total_spent"] for period in shown] == [0], "what Ben saw before"
    assert (await client.get(f"/base-budgets/{budget_id}/utilizations", headers=headers)).json() == shown, "what Ben sees after"
    assert [status for status, _ in await _answers(client, owner_headers, changes)] == [200, 200, 201, 200, 200, 204], "Ana's changes"


@pytest.fixture
async def behind(client, shared, freeze_now):
    """Share with the member, on 1 June, a budget repeating every month since January and missing May and June

    Returns:
        Tuple of (budget_id, the start of each period it had, oldest first)
    """
    freeze_now(BASE_BUDGET_ROUTES, _ON_1_JUNE)
    owner_headers, _, member_id, _, _ = shared
    category_id = await _get_system_category_id(client, owner_headers)
    budget_id = await seed_base_budget(client, owner_headers, [category_id], recurs=True, period_start=date(2026, 1, 1), overall_limit=50000)
    periods = (await client.get(f"/base-budgets/{budget_id}/utilizations", headers=owner_headers)).json()
    for period in periods[-2:]:
        assert (await client.delete(f"/budgets/{period['budget_id']}", headers=owner_headers)).status_code == 204
    await share_base_budget(owner_headers, budget_id, member_id, "write")
    return budget_id, [period["period_start"] for period in periods]


def _adding(budget_id: str, *starts: str) -> list[tuple]:
    """Return the requests adding a period to a budget on each start"""
    return [("POST", f"/base-budgets/{budget_id}/budgets", {"period_start": start, "overall_limit": 50000}) for start in starts]


async def test_write_access_adds_a_repeating_budgets_next_period_and_no_other(client, shared, behind, freeze_now):
    """Ben adds each period Ana's schedule made due, in order. He can't skip one, go back before her first or go ahead"""
    _, headers, member_id, _, _ = shared
    budget_id, starts = behind
    may, june = starts[-2:]

    # A later period of another budget Ben can see says nothing about what this one is due
    await seed_base_budget(
        client, headers, [await _get_system_category_id(client, headers)], period_start=date(2026, 6, 1), overall_limit=50000
    )

    skipping_may = await _answers(client, headers, _adding(budget_id, june))

    # Ben is in Tokyo, where June has begun, while Ana in Toronto is still on the evening of 31 May
    async with TestSession() as session:
        await session.execute(update(User).where(User.id == UUID(member_id)).values(tz="Asia/Tokyo"))
        await session.commit()
    freeze_now(BASE_BUDGET_ROUTES, datetime(2026, 6, 1, 2, 0, tzinfo=UTC))
    on_31_may = await _answers(client, headers, _adding(budget_id, "2025-12-01", may, may, june))
    freeze_now(BASE_BUDGET_ROUTES, _ON_1_JUNE)
    on_1_june = await _answers(client, headers, _adding(budget_id, june))

    exists = (409, "A budget instance already exists for this period")
    assert skipping_may == [(403, _NOT_NEXT)]
    assert on_31_may == [(403, _NOT_NEXT), (201, None), exists, (403, _NOT_NEXT)]
    assert on_1_june == [(201, None)]
    periods = (await client.get(f"/base-budgets/{budget_id}/utilizations", headers=headers)).json()
    assert [period["period_start"] for period in periods] == starts


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        ({"recurs": False}, (403, _NOT_NEXT)),
        ({"is_archived": True}, (409, "Cannot generate budget instances for an archived base budget")),
    ],
    ids=["one-off", "archived"],
)
async def test_write_access_adds_no_period_once_the_owner_stops_the_schedule(client, shared, behind, change, expected):
    """Ana stops the budget repeating or archives it, and Ben can't add the period that was due"""
    owner_headers, headers, _, _, _ = shared
    budget_id, starts = behind
    assert (await client.patch(f"/base-budgets/{budget_id}", json=change, headers=owner_headers)).status_code == 200

    assert await _answers(client, headers, _adding(budget_id, starts[-2])) == [expected]


async def test_adding_the_next_period_waits_for_the_owner_archiving_the_budget(client, shared, behind):
    """Ben adds the due period while Ana's archiving is still saving, and the archived budget refuses it"""
    _, headers, _, _, _ = shared
    budget_id, starts = behind
    _, path, body = _adding(budget_id, starts[-2])[0]

    async with TestSession() as archiving:
        await archiving.execute(update(BaseBudget).where(BaseBudget.id == UUID(budget_id)).values(is_archived=True))
        pid = await archiving.scalar(text("SELECT pg_backend_pid()"))
        adding = asyncio.create_task(client.post(path, json=body, headers=headers))
        await _wait_until_waiting_on(pid, adding)
        await archiving.commit()
    resp = await adding

    assert (resp.status_code, resp.json()["detail"]) == (409, "Cannot generate budget instances for an archived base budget")


async def test_write_access_starts_no_schedule(client, shared, behind):
    """A repeating budget with no period has no next one, so its owner picks where it starts"""
    owner_headers, headers, _, _, _ = shared
    budget_id, starts = behind
    for period in (await client.get(f"/base-budgets/{budget_id}/utilizations", headers=owner_headers)).json():
        await client.delete(f"/budgets/{period['budget_id']}", headers=owner_headers)

    assert await _answers(client, headers, _adding(budget_id, starts[0])) == [(403, _NOT_NEXT)]
    assert await _answers(client, owner_headers, _adding(budget_id, starts[0])) == [(201, None)]


async def test_read_access_adds_no_period(client, shared, behind):
    """Someone who may only read the budget can't add even the period that is due"""
    owner_headers, headers, member_id, _, _ = shared
    budget_id, starts = behind
    await share_base_budget(owner_headers, budget_id, member_id, "read")

    assert await _answers(client, headers, _adding(budget_id, starts[-2])) == [_REFUSED]


@pytest.mark.parametrize(
    ("field", "status", "name"), [("recurs", 200, "Renamed"), ("is_archived", 409, "Family Budget")], ids=["repeating", "archiving"]
)
async def test_a_rename_waits_for_the_owners_change_and_keeps_it(client, shared, field, status, name):
    """Ben renames the budget while Ana's change is still saving. Hers is kept, and a budget she archived refuses his"""
    owner_headers, headers, member_id, budget_id, _ = shared
    await share_base_budget(owner_headers, budget_id, member_id, "write")
    before = (await client.get(f"/base-budgets/{budget_id}", headers=owner_headers)).json()

    async with TestSession() as owners_change:
        await owners_change.execute(update(BaseBudget).where(BaseBudget.id == UUID(budget_id)).values({field: not before[field]}))
        pid = await owners_change.scalar(text("SELECT pg_backend_pid()"))
        rename = asyncio.create_task(client.patch(f"/base-budgets/{budget_id}", json={"name": "Renamed"}, headers=headers))
        await _wait_until_waiting_on(pid, rename)
        await owners_change.commit()
    resp = await rename

    assert resp.status_code == status, resp.text
    after = (await client.get(f"/base-budgets/{budget_id}", headers=owner_headers)).json()
    assert (after["name"], after[field]) == (name, not before[field])


@pytest.mark.parametrize("level", ["read", "write"])
async def test_only_the_owner_deletes_a_budget(client, shared, level):
    """No level lets someone else delete the budget, and the owner still can, sharing and all"""
    owner_headers, headers, member_id, budget_id, _ = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)
    delete = [("DELETE", f"/base-budgets/{budget_id}", None)]

    assert await _answers(client, headers, delete) == [(403, "Only a budget's owner can delete it")]
    assert await _answers(client, owner_headers, delete) == [(204, None)]
    assert (await client.get("/base-budgets", headers=headers)).json() == []
