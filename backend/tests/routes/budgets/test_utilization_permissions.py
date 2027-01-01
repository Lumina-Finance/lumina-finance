"""Route tests for budget utilization endpoints."""

import pytest

from tests.routes.budgets._utilization_helpers import (
    NONEXISTENT_ID,
    _create_base_with_instance,
    _create_second_user,
    _get_base_budget_utilizations,
    _get_budget_utilization_entry,
)
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.group_helpers import setup_group_with_member, share_base_budget

# --- GET /base-budgets/{id}/utilizations — auth and permissions ---


async def test_get_budget_utilization_unauthenticated_returns_401(client):
    """Anonymous requests are rejected before reaching the handler."""
    resp = await client.get(f"/base-budgets/{NONEXISTENT_ID}/utilizations")
    assert resp.status_code == 401


async def test_get_budget_utilization_other_users_personal_budget_returns_404(client):
    """A second user cannot access another user's personal base budget."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    base_id, _ = await _create_base_with_instance(client, headers)

    other_headers, _ = await _create_second_user(client)
    resp = await _get_base_budget_utilizations(client, other_headers, base_id)
    assert resp.status_code == 404


async def test_get_budget_utilization_personal_owner_can_read_own(client):
    """A personal budget owner can read its utilization."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_id, budget_id = await _create_base_with_instance(client, headers)

    entry = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert entry["budget_id"] == budget_id


@pytest.mark.parametrize("level", ["read", "write", "admin"])
async def test_get_budget_utilization_is_readable_at_every_shared_level(client, level):
    """A member of the owner's group gets 404 until the budget is shared with them, and then reads it at any level."""
    owner_headers, member_headers, member_id, _ = await setup_group_with_member(client)
    base_id, budget_id = await _create_base_with_instance(client, owner_headers)
    assert (await _get_base_budget_utilizations(client, member_headers, base_id)).status_code == 404

    await share_base_budget(owner_headers, base_id, member_id, level)

    entry = await _get_budget_utilization_entry(client, member_headers, base_id, budget_id)
    assert entry == await _get_budget_utilization_entry(client, owner_headers, base_id, budget_id)
    assert (len(entry["categories"]), entry["total_spent"]) == (1, 0)
