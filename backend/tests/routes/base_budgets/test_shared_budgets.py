"""What someone a budget is shared with can do to it and its periods, at each level their access can have"""

import pytest

from tests.routes.base_budgets._helpers import _create_budget_instance
from tests.routes.support.group_helpers import (
    promote_member,
    seed_base_budget,
    setup_group_with_member,
    share_base_budget,
)
from tests.routes.support.transaction_helpers import _get_system_category_id

_REFUSED = (403, "Insufficient permissions")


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


def _changes(budget_id: str, period_id: str) -> list[tuple]:
    """Return every change to a budget and its periods short of deleting the budget, deleting the period last"""
    return [
        ("PATCH", f"/base-budgets/{budget_id}", {"name": "Renamed"}),
        ("POST", f"/base-budgets/{budget_id}/budgets", {"period_start": "2026-04-01", "overall_limit": 50000}),
        ("PATCH", f"/budgets/{period_id}", {"overall_limit": 70000}),
        ("DELETE", f"/budgets/{period_id}", None),
    ]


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
        *_changes(budget_id, period_id),
        ("DELETE", f"/base-budgets/{budget_id}", None),
    ]

    answers = await _answers(client, headers, requests)

    assert set(answers) == {(404, "Budget not found")}
    assert (await client.get("/base-budgets", headers=headers)).json() == []
    assert (await client.get("/budgets", headers=headers)).json() == []


@pytest.mark.parametrize("level", ["read", "write", "admin"])
async def test_every_level_reads_a_shared_budget_and_its_periods(client, shared, level):
    """The member sees the budget and its period wherever the owner does, naming no group"""
    owner_headers, headers, member_id, budget_id, period_id = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)

    for path in (f"/base-budgets/{budget_id}", f"/budgets/{period_id}", "/base-budgets", "/budgets"):
        seen = await client.get(path, headers=headers)
        assert seen.status_code == 200, path
        assert seen.json() == (await client.get(path, headers=owner_headers)).json(), path
    assert (await client.get(f"/base-budgets/{budget_id}", headers=headers)).json()["group_id"] is None


@pytest.mark.parametrize(
    ("level", "expected"),
    [("read", [_REFUSED] * 4), ("write", [_REFUSED] * 4), ("admin", [(200, None), (201, None), (200, None), (204, None)])],
)
async def test_only_the_admin_level_changes_a_shared_budget(client, shared, level, expected):
    """Editing the budget, and adding, editing and deleting its periods, all take the admin level"""
    owner_headers, headers, member_id, budget_id, period_id = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)

    assert await _answers(client, headers, _changes(budget_id, period_id)) == expected


@pytest.mark.parametrize("level", ["read", "write", "admin"])
async def test_only_the_owner_deletes_a_budget(client, shared, level):
    """No level lets someone else delete the budget, and the owner still can, sharing and all"""
    owner_headers, headers, member_id, budget_id, _ = shared
    await share_base_budget(owner_headers, budget_id, member_id, level)
    delete = [("DELETE", f"/base-budgets/{budget_id}", None)]

    assert await _answers(client, headers, delete) == [(403, "Only a budget's owner can delete it")]
    assert await _answers(client, owner_headers, delete) == [(204, None)]
    assert (await client.get("/base-budgets", headers=headers)).json() == []
