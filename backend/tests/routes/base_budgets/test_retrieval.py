from tests.routes.base_budgets._helpers import (
    NONEXISTENT_ID,
    _create_base_budget,
    _create_category,
    _create_second_user,
)
from tests.routes.support import _create_user, _get_auth_header

# --- GET /base-budgets/{base_budget_id} ---


async def test_get_base_budget_returns_200(client):
    """Owner can retrieve their personal base budget with the full response body populated."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    user_id = signup_resp.json()["user"]["id"]

    cat_id = await _create_category(client, headers)
    create_resp = await _create_base_budget(client, headers, category_ids=[cat_id])
    base_budget_id = create_resp.json()["id"]

    resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == base_budget_id
    assert data["name"] == "March Budget"
    assert data["owner_id"] == user_id
    assert data["group_id"] is None
    assert data["currency"] == "CAD"
    assert data["recurrence_freq"] == "monthly"
    assert data["instance_length"] == 1
    assert data["recurrence_dom"] == 1
    assert data["recurs"] is False
    assert data["created_at"] is not None
    assert data["category_ids"] == [cat_id]


async def test_get_base_budget_nonexistent_returns_404(client):
    """Non-existent base budget ID returns 404."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get(f"/base-budgets/{NONEXISTENT_ID}", headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"


async def test_get_base_budget_other_users_returns_404(client):
    """User cannot retrieve another user's personal base budget."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    other_headers, _ = await _create_second_user(client)

    create_resp = await _create_base_budget(client, headers)
    base_budget_id = create_resp.json()["id"]

    resp = await client.get(f"/base-budgets/{base_budget_id}", headers=other_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Budget not found"


async def test_get_base_budget_excludes_soft_deleted_categories(client):
    """GET returns only currently-active tracked categories."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_keep = await _create_category(client, headers, name="Test Groceries")
    cat_remove = await _create_category(client, headers, name="Test Takeout")
    create_resp = await _create_base_budget(
        client,
        headers,
        category_ids=[cat_keep, cat_remove],
    )
    base_budget_id = create_resp.json()["id"]

    await client.patch(
        f"/base-budgets/{base_budget_id}",
        json={"category_ids": [cat_keep]},
        headers=headers,
    )

    resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 200
    assert resp.json()["category_ids"] == [cat_keep]


async def test_get_base_budget_orders_categories_by_name(client):
    """GET returns tracked categories ordered by category name, not by the order they were sent."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_water = await _create_category(client, headers, name="Test Water")
    cat_electricity = await _create_category(client, headers, name="Test Electricity")
    cat_gas = await _create_category(client, headers, name="Test Gas")
    create_resp = await _create_base_budget(
        client,
        headers,
        category_ids=[cat_water, cat_gas, cat_electricity],
    )
    base_budget_id = create_resp.json()["id"]

    resp = await client.get(f"/base-budgets/{base_budget_id}", headers=headers)

    assert resp.status_code == 200
    assert resp.json()["category_ids"] == [cat_electricity, cat_gas, cat_water]


async def test_get_base_budget_unauthenticated_returns_401(client):
    """Getting a base budget without auth returns 401."""
    resp = await client.get(f"/base-budgets/{NONEXISTENT_ID}")

    assert resp.status_code == 401
