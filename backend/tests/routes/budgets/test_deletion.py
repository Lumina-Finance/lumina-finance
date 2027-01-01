import asyncio
from uuid import UUID

from sqlalchemy import delete, text

from app.models.budget import BaseBudget
from tests.conftest import TestSession
from tests.routes.budgets._helpers import (
    NONEXISTENT_ID,
    _create_base_budget,
    _create_budget_instance,
    _create_category,
    _create_second_user,
)
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.lock_helpers import _wait_until_waiting_on

# --- DELETE /budgets/{budget_id} ---


async def test_delete_budget_returns_204(client):
    """Owner can delete their instance; a subsequent GET returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_resp = await _create_base_budget(client, headers)
    instance_resp = await _create_budget_instance(client, headers, base_resp.json()["id"])
    instance_id = instance_resp.json()["id"]

    resp = await client.delete(f"/budgets/{instance_id}", headers=headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/budgets/{instance_id}", headers=headers)
    assert get_resp.status_code == 404


async def test_delete_budget_does_not_delete_base(client):
    """Deleting a single instance leaves the parent base budget intact."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_resp = await _create_base_budget(client, headers)
    base_budget_id = base_resp.json()["id"]
    original_base = base_resp.json()
    instance_resp = await _create_budget_instance(client, headers, base_budget_id)
    instance_id = instance_resp.json()["id"]

    del_resp = await client.delete(f"/budgets/{instance_id}", headers=headers)
    assert del_resp.status_code == 204

    base_after = (await client.get(f"/base-budgets/{base_budget_id}", headers=headers)).json()
    # Field-by-field assertions surface a clearer failure than a dict-equality diff
    assert base_after["id"] == original_base["id"]
    assert base_after["name"] == original_base["name"]
    assert base_after["currency"] == original_base["currency"]
    assert base_after["category_ids"] == original_base["category_ids"]
    assert base_after["recurrence_freq"] == original_base["recurrence_freq"]
    assert base_after["instance_length"] == original_base["instance_length"]
    assert base_after["recurs"] == original_base["recurs"]
    assert base_after["created_at"] == original_base["created_at"]


async def test_delete_budget_preserves_base_tracked_categories(client):
    """Deleting an instance must not cascade upward into the base's tracked-category rows."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_a = await _create_category(client, headers, name="Test Category A")
    cat_b = await _create_category(client, headers, name="Test Category B")
    base_resp = await _create_base_budget(client, headers, category_ids=[cat_a, cat_b])
    base_budget_id = base_resp.json()["id"]
    original_category_ids = sorted(base_resp.json()["category_ids"])

    instance_resp = await _create_budget_instance(client, headers, base_budget_id)
    instance_id = instance_resp.json()["id"]

    del_resp = await client.delete(f"/budgets/{instance_id}", headers=headers)
    assert del_resp.status_code == 204

    base_after = (await client.get(f"/base-budgets/{base_budget_id}", headers=headers)).json()
    assert sorted(base_after["category_ids"]) == original_category_ids


async def test_delete_budget_does_not_delete_sibling_instances(client):
    """Deleting one instance leaves siblings under the same base intact and unmutated."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_resp = await _create_base_budget(client, headers)
    base_budget_id = base_resp.json()["id"]
    march = await _create_budget_instance(
        client,
        headers,
        base_budget_id,
        period_start="2026-03-01",
    )
    april = await _create_budget_instance(
        client,
        headers,
        base_budget_id,
        period_start="2026-04-01",
        overall_limit=200000,
    )

    del_resp = await client.delete(f"/budgets/{march.json()['id']}", headers=headers)
    assert del_resp.status_code == 204

    survivor = await client.get(f"/budgets/{april.json()['id']}", headers=headers)
    assert survivor.status_code == 200
    data = survivor.json()
    assert data["period_start"] == "2026-04-01"
    assert data["period_end"] == "2026-04-30"
    assert data["overall_limit"] == 200000


async def test_delete_budget_twice_returns_404(client):
    """Deleting the same instance twice — first 204, second 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_resp = await _create_base_budget(client, headers)
    instance_resp = await _create_budget_instance(client, headers, base_resp.json()["id"])
    instance_id = instance_resp.json()["id"]

    first = await client.delete(f"/budgets/{instance_id}", headers=headers)
    assert first.status_code == 204

    second = await client.delete(f"/budgets/{instance_id}", headers=headers)
    assert second.status_code == 404
    assert second.json()["detail"] == "Budget not found"


async def test_delete_budget_whose_base_is_deleted_while_waiting_returns_404(client):
    """Deleting a period waits for its budget's delete still saving, then finds it gone rather than failing"""
    headers = _get_auth_header(await _create_user(client))
    base_budget_id = (await _create_base_budget(client, headers)).json()["id"]
    instance_id = (await _create_budget_instance(client, headers, base_budget_id)).json()["id"]

    async with TestSession() as deleting:
        await deleting.execute(delete(BaseBudget).where(BaseBudget.id == UUID(base_budget_id)))
        pid = await deleting.scalar(text("SELECT pg_backend_pid()"))
        request = asyncio.create_task(client.delete(f"/budgets/{instance_id}", headers=headers))
        await _wait_until_waiting_on(pid, request)
        await deleting.commit()
    resp = await request

    assert (resp.status_code, resp.json()["detail"]) == (404, "Budget not found")


async def test_delete_budget_nonexistent_returns_404(client):
    """DELETE with a non-existent instance ID returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.delete(f"/budgets/{NONEXISTENT_ID}", headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"


async def test_delete_budget_other_users_returns_404(client):
    """User cannot delete another user's personal instance — 404, instance preserved."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    other_headers, _ = await _create_second_user(client)

    base_resp = await _create_base_budget(client, headers)
    instance_resp = await _create_budget_instance(client, headers, base_resp.json()["id"])
    instance_id = instance_resp.json()["id"]

    resp = await client.delete(f"/budgets/{instance_id}", headers=other_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"

    get_resp = await client.get(f"/budgets/{instance_id}", headers=headers)
    assert get_resp.status_code == 200


async def test_delete_budget_with_base_budget_uuid_returns_404(client):
    """DELETE /budgets/{base_budget_id} returns 404 — base IDs and instance IDs are distinct namespaces."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_resp = await _create_base_budget(client, headers)
    base_budget_id = base_resp.json()["id"]
    instance_resp = await _create_budget_instance(client, headers, base_budget_id)
    instance_id = instance_resp.json()["id"]

    # Probe DELETE with the BASE UUID — must not resolve
    resp = await client.delete(f"/budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"

    # Side-effect pin: the actual instance still exists
    get_resp = await client.get(f"/budgets/{instance_id}", headers=headers)
    assert get_resp.status_code == 200


async def test_delete_budget_unauthenticated_returns_401(client):
    """DELETE on a real instance without auth returns 401 (auth runs before DB lookup)."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    base_resp = await _create_base_budget(client, headers)
    instance_resp = await _create_budget_instance(client, headers, base_resp.json()["id"])
    instance_id = instance_resp.json()["id"]

    resp = await client.delete(f"/budgets/{instance_id}")

    assert resp.status_code == 401
