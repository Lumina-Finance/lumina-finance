"""Route tests for the account balance snapshot endpoints and lifecycle hooks."""

import pytest

from tests.routes.accounts._balance_snapshot_helpers import NONEXISTENT_ID, _create_second_user
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.group_helpers import seed_account, setup_group_with_member, share_account

# --- GET /accounts/{account_id}/snapshots — auth and permissions ---


async def test_list_snapshots_unauthenticated_returns_401(client):
    """Anonymous requests are rejected before reaching the handler."""
    resp = await client.get(f"/accounts/{NONEXISTENT_ID}/snapshots")
    assert resp.status_code == 401


async def test_list_snapshots_unknown_account_returns_404(client):
    """A nonexistent account UUID returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get(f"/accounts/{NONEXISTENT_ID}/snapshots", headers=headers)
    assert resp.status_code == 404


async def test_list_snapshots_other_users_personal_account_returns_404(client):
    """A second user cannot enumerate the existence of a personal account they don't own."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    account_resp = await _create_account(client, headers)
    account_id = account_resp.json()["id"]

    other_headers, _ = await _create_second_user(client)

    resp = await client.get(f"/accounts/{account_id}/snapshots", headers=other_headers)
    assert resp.status_code == 404


async def test_list_snapshots_personal_owner_can_read_own_account(client):
    """A personal account owner can read their own snapshots."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    account_resp = await _create_account(client, headers)
    account_id = account_resp.json()["id"]

    resp = await client.get(f"/accounts/{account_id}/snapshots", headers=headers)
    assert resp.status_code == 200
    assert len(resp.json()) == 1
    assert resp.json()[0]["balance"] == 0


@pytest.mark.parametrize("level", ["read", "write", "admin"])
async def test_list_snapshots_is_readable_at_every_shared_level(client, level):
    """A member of the owner's group gets 404, not 403, until the account is shared with them, and then reads it at any level."""
    owner_headers, member_headers, member_id, _ = await setup_group_with_member(client)
    account_id = await seed_account(client, owner_headers)
    assert (await client.get(f"/accounts/{account_id}/snapshots", headers=member_headers)).status_code == 404

    await share_account(owner_headers, account_id, member_id, level)

    resp = await client.get(f"/accounts/{account_id}/snapshots", headers=member_headers)
    assert resp.status_code == 200
    assert [snapshot["balance"] for snapshot in resp.json()] == [0]
