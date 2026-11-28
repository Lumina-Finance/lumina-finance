"""What members can read and change on a group's categories, seeded since no route creates them"""

from tests.routes.categories._helpers import _create_category
from tests.routes.support import _create_user, _get_auth_header, _get_system_merchant_id, sign_up_confirmed
from tests.routes.support.group_helpers import OUTSIDER_SIGNUP, create_group, seed_group_category, setup_group_with_member

# --- Group categories: GET /categories ---


async def test_list_categories_with_group_filter_as_admin(client):
    """Admin passing group_id returns personal + that group's categories."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_category(client, admin_headers, name="Personal Cat", kind="expense")
    await seed_group_category(client, admin_headers, group_id, name="Shared Cat", kind="expense")

    resp = await client.get(f"/categories?group_id={group_id}", headers=admin_headers)

    assert resp.status_code == 200
    names = {c["name"] for c in resp.json()}
    assert "Personal Cat" in names
    assert "Shared Cat" in names


async def test_list_categories_with_group_filter_as_member(client):
    """Non-admin member passing group_id also sees group categories."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)

    await seed_group_category(client, admin_headers, group_id, name="Shared Cat", kind="expense")

    resp = await client.get(f"/categories?group_id={group_id}", headers=member_headers)

    assert resp.status_code == 200
    names = {c["name"] for c in resp.json()}
    assert "Shared Cat" in names


async def test_list_categories_without_group_filter_excludes_group(client):
    """Without group_id filter, only personal categories are returned."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_category(client, admin_headers, name="Personal Cat", kind="expense")
    await seed_group_category(client, admin_headers, group_id, name="Shared Cat", kind="expense")

    resp = await client.get("/categories", headers=admin_headers)

    assert resp.status_code == 200
    names = {c["name"] for c in resp.json()}
    assert "Personal Cat" in names
    assert "Shared Cat" not in names


async def test_list_categories_group_filter_non_member_returns_404(client):
    """Non-member passing group_id filter returns 404."""
    _, _, _, group_id = await setup_group_with_member(client)
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/categories?group_id={group_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_get_group_category_as_member(client):
    """Non-admin member can view a group category."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")

    resp = await client.get(f"/categories/{category_id}", headers=member_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "Shared"
    assert resp.json()["group_id"] == group_id


async def test_get_group_category_non_member_returns_404(client):
    """Non-member cannot view a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/categories/{category_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_list_categories_with_group_filter_excludes_other_groups(client):
    """Category created in Group A must not appear when listing with Group B's filter."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    group_a = await create_group(client, headers)
    group_b = await create_group(client, headers)

    await _create_category(client, headers, name="Personal Cat", kind="expense")
    await seed_group_category(client, headers, group_a, name="Group A Cat", kind="expense")
    await seed_group_category(client, headers, group_b, name="Group B Cat", kind="expense")

    resp = await client.get(f"/categories?group_id={group_b}", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    names = {c["name"] for c in data}
    assert "Personal Cat" in names
    assert "Group B Cat" in names
    assert "Group A Cat" not in names


# --- Group categories: PATCH /categories ---


async def test_patch_group_category_null_name_leaves_record_unchanged(client):
    """Reject an administrator's null name without changing the group record"""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Custom Test Category", icon="🍽️")
    url = f"/categories/{category_id}"
    original = (await client.get(url, headers=admin_headers)).json()

    resp = await client.patch(url, json={"name": None, "icon": None}, headers=admin_headers)

    assert resp.status_code == 422
    assert any(error["loc"] == ["body", "name"] for error in resp.json()["detail"])
    stored = await client.get(url, headers=admin_headers)
    assert stored.status_code == 200
    assert stored.json() == original


async def test_patch_group_category_as_admin(client):
    """Admin can update a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Old Name")

    resp = await client.patch(f"/categories/{category_id}", json={"name": "New Name"}, headers=admin_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "New Name"


async def test_patch_group_category_as_non_admin_returns_403(client):
    """Non-admin member cannot update a group category."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")

    resp = await client.patch(f"/categories/{category_id}", json={"name": "Hacked"}, headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"


async def test_patch_group_category_non_member_returns_404(client):
    """Non-member cannot see or update a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.patch(f"/categories/{category_id}", json={"name": "Hacked"}, headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Category not found"


async def test_patch_group_category_rename_to_duplicate_returns_409(client):
    """Renaming a group category to an existing group category name returns 409."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await seed_group_category(client, admin_headers, group_id, name="Food", kind="expense")
    category_id = await seed_group_category(client, admin_headers, group_id, name="Test Transport", kind="expense")

    resp = await client.patch(f"/categories/{category_id}", json={"name": "Food"}, headers=admin_headers)

    assert resp.status_code == 409
    assert "already exists" in resp.json()["detail"]

    # Verify the category was not mutated
    get_resp = await client.get(f"/categories/{category_id}", headers=admin_headers)
    assert get_resp.json()["name"] == "Test Transport"


async def test_patch_group_category_rename_to_a_system_name_returns_409(client):
    """A group category cannot take a system category's name."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Test Transport", kind="expense")

    resp = await client.patch(f"/categories/{category_id}", json={"name": "transfer"}, headers=admin_headers)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Category with this name already exists"
    stored = await client.get(f"/categories/{category_id}", headers=admin_headers)
    assert stored.json()["name"] == "Test Transport"


async def test_patch_group_category_rename_to_a_personal_name_is_allowed(client):
    """A group category can take the name of one of its admin's personal categories."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    personal = await _create_category(client, admin_headers, name="Coexist Test", kind="expense")
    category_id = await seed_group_category(client, admin_headers, group_id, name="Test Transport", kind="expense")

    resp = await client.patch(f"/categories/{category_id}", json={"name": "Coexist Test"}, headers=admin_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "Coexist Test"
    personal_after = await client.get(f"/categories/{personal.json()['id']}", headers=admin_headers)
    assert personal_after.json()["name"] == "Coexist Test"


# --- Group categories: DELETE /categories ---


async def test_delete_group_category_as_admin(client):
    """Admin can delete a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="ToDelete")

    resp = await client.delete(f"/categories/{category_id}", headers=admin_headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/categories/{category_id}", headers=admin_headers)
    assert get_resp.status_code == 404


async def test_delete_group_category_as_non_admin_returns_403(client):
    """Non-admin member cannot delete a group category."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")

    resp = await client.delete(f"/categories/{category_id}", headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"


async def test_delete_group_category_non_member_returns_404(client):
    """Non-member cannot see or delete a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.delete(f"/categories/{category_id}", headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Category not found"


async def test_delete_category_referenced_by_transaction_returns_409(client):
    """Deleting a category that has transactions referencing it returns 409."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    # Set up a category, account, and a transaction referencing the category
    cat_resp = await _create_category(client, headers, name="Test Deletable")
    category_id = cat_resp.json()["id"]

    acct_resp = await client.post(
        "/accounts",
        json={
            "account_kind": "asset",
            "account_type": "checking",
            "name": "Chequing",
            "currency": "CAD",
        },
        headers=headers,
    )
    account_id = acct_resp.json()["id"]

    await client.post(
        "/transactions",
        json={
            "account_id": account_id,
            "category_id": category_id,
            "dt": "2026-03-15",
            "amount": -5000,
            "currency": "CAD",
            "merchant_id": await _get_system_merchant_id(client, headers),
        },
        headers=headers,
    )

    resp = await client.delete(f"/categories/{category_id}", headers=headers)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Category is referenced by existing transactions"
