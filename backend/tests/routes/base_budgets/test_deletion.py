import asyncio
from uuid import UUID

from sqlalchemy import delete, text

from app.models.budget import BaseBudget
from tests.conftest import TestSession
from tests.routes.base_budgets._helpers import (
    NONEXISTENT_ID,
    _create_base_budget,
    _create_category,
    _create_second_user,
)
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.lock_helpers import _wait_until_waiting_on

# --- DELETE /base-budgets/{base_budget_id} ---


async def test_delete_base_budget_returns_204(client):
    """Owner can delete their personal base budget; a subsequent GET returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    create_resp = await _create_base_budget(client, headers)
    base_budget_id = create_resp.json()["id"]

    resp = await client.delete(f"/base-budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)
    assert get_resp.status_code == 404


async def test_delete_base_budget_with_tracked_categories_succeeds(client):
    """Deleting a base budget with tracked categories succeeds via the FK cascade."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_id = await _create_category(client, headers)
    create_resp = await _create_base_budget(client, headers, category_ids=[cat_id])
    base_budget_id = create_resp.json()["id"]

    resp = await client.delete(f"/base-budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)
    assert get_resp.status_code == 404


async def test_delete_base_budget_twice_returns_404(client):
    """Deleting the same base budget twice — first call 204, second call 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    create_resp = await _create_base_budget(client, headers)
    base_budget_id = create_resp.json()["id"]

    first = await client.delete(f"/base-budgets/{base_budget_id}", headers=headers)
    assert first.status_code == 204

    second = await client.delete(f"/base-budgets/{base_budget_id}", headers=headers)
    assert second.status_code == 404
    assert second.json()["detail"] == "Budget not found"


async def test_delete_base_budget_deleted_while_waiting_returns_404(client):
    """A repeated delete waits for the first one still saving, then finds the budget gone rather than failing"""
    headers = _get_auth_header(await _create_user(client))
    base_budget_id = (await _create_base_budget(client, headers)).json()["id"]

    async with TestSession() as deleting:
        await deleting.execute(delete(BaseBudget).where(BaseBudget.id == UUID(base_budget_id)))
        pid = await deleting.scalar(text("SELECT pg_backend_pid()"))
        request = asyncio.create_task(client.delete(f"/base-budgets/{base_budget_id}", headers=headers))
        await _wait_until_waiting_on(pid, request)
        await deleting.commit()
    resp = await request

    assert (resp.status_code, resp.json()["detail"]) == (404, "Budget not found")


async def test_delete_base_budget_nonexistent_returns_404(client):
    """DELETE with a non-existent base budget ID returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.delete(f"/base-budgets/{NONEXISTENT_ID}", headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"


async def test_delete_base_budget_other_users_returns_404(client):
    """User cannot delete another user's personal base budget."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    other_headers, _ = await _create_second_user(client)

    create_resp = await _create_base_budget(client, headers)
    base_budget_id = create_resp.json()["id"]

    resp = await client.delete(f"/base-budgets/{base_budget_id}", headers=other_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"

    # Confirm the budget still exists from the owner's perspective
    get_resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)
    assert get_resp.status_code == 200


async def test_delete_base_budget_unauthenticated_returns_401(client):
    """DELETE without auth returns 401."""
    resp = await client.delete(f"/base-budgets/{NONEXISTENT_ID}")

    assert resp.status_code == 401
