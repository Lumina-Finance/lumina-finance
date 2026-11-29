"""What members can read and change on a group's merchants, seeded since no route creates them"""

from tests.routes.merchants._helpers import _create_category, _create_merchant, _get_system_category_id, _own_merchant_names
from tests.routes.support import _create_user, _get_auth_header, sign_up_confirmed
from tests.routes.support.group_helpers import (
    OUTSIDER_SIGNUP,
    create_group,
    seed_group_category,
    seed_group_merchant,
    setup_group_with_member,
)

# --- Group merchants: GET /merchants ---


async def test_list_merchants_with_group_filter_as_admin(client):
    """Admin passing group_id returns personal + that group's merchants."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_merchant(client, admin_headers, name="Personal Store")
    await seed_group_merchant(client, admin_headers, group_id, "Shared Store")

    resp = await client.get(f"/merchants?group_id={group_id}", headers=admin_headers)

    assert resp.status_code == 200
    names = {m["name"] for m in resp.json()}
    assert "Personal Store" in names
    assert "Shared Store" in names


async def test_list_merchants_with_group_filter_as_member(client):
    """Non-admin member passing group_id also sees group merchants."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)

    await seed_group_merchant(client, admin_headers, group_id, "Shared Store")

    resp = await client.get(f"/merchants?group_id={group_id}", headers=member_headers)

    assert resp.status_code == 200
    names = {m["name"] for m in resp.json()}
    assert "Shared Store" in names


async def test_list_merchants_without_group_filter_excludes_group(client):
    """Without group_id filter, only personal merchants are returned."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_merchant(client, admin_headers, name="Personal Store")
    await seed_group_merchant(client, admin_headers, group_id, "Shared Store")

    resp = await client.get("/merchants", headers=admin_headers)

    assert resp.status_code == 200
    names = {m["name"] for m in resp.json()}
    assert "Personal Store" in names
    assert "Shared Store" not in names


async def test_list_merchants_group_filter_non_member_returns_404(client):
    """Non-member passing group_id filter returns 404."""
    _, _, _, group_id = await setup_group_with_member(client)
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/merchants?group_id={group_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_get_group_merchant_as_member(client):
    """Non-admin member can view a group merchant."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")

    resp = await client.get(f"/merchants/{merchant_id}", headers=member_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "Shared"
    assert resp.json()["group_id"] == group_id


async def test_get_group_merchant_non_member_returns_404(client):
    """Non-member cannot view a group merchant."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/merchants/{merchant_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_list_merchants_with_group_filter_excludes_other_groups(client):
    """Merchant created in Group A must not appear when listing with Group B's filter."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    group_a = await create_group(client, headers)
    group_b = await create_group(client, headers)

    await _create_merchant(client, headers, name="Personal Store")
    await seed_group_merchant(client, headers, group_a, "Group A Store")
    await seed_group_merchant(client, headers, group_b, "Group B Store")

    resp = await client.get(f"/merchants?group_id={group_b}", headers=headers)

    assert resp.status_code == 200
    assert set(_own_merchant_names(resp)) == {"Personal Store", "Group B Store"}


async def test_list_merchants_group_filter_supports_search_and_pagination(client):
    """Search and pagination respect personal + selected-group merchant scope."""
    headers = _get_auth_header(await _create_user(client))

    group_a = await create_group(client, headers)
    group_b = await create_group(client, headers)

    await _create_merchant(client, headers, name="Alpha Shared Personal")
    await seed_group_merchant(client, headers, group_b, "Beta Shared Group")
    await seed_group_merchant(client, headers, group_a, "Gamma Shared Other Group")

    first_page = await client.get(f"/merchants?group_id={group_b}&q=shared&limit=1", headers=headers)
    second_page = await client.get(f"/merchants?group_id={group_b}&q=shared&limit=1&offset=1", headers=headers)

    assert first_page.status_code == 200
    assert [merchant["name"] for merchant in first_page.json()] == ["Alpha Shared Personal"]
    assert second_page.status_code == 200
    assert [merchant["name"] for merchant in second_page.json()] == ["Beta Shared Group"]


# --- Group merchants: PATCH /merchants ---


async def test_patch_group_merchant_as_admin(client):
    """Admin can update a group merchant."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Old Name")

    resp = await client.patch(f"/merchants/{merchant_id}", json={"name": "New Name"}, headers=admin_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "New Name"


async def test_patch_group_merchant_null_name_returns_422_without_changes(client):
    """Reject an explicit null name from a group admin without changing the merchant"""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared Store")
    original = (await client.get(f"/merchants/{merchant_id}", headers=admin_headers)).json()

    resp = await client.patch(f"/merchants/{merchant_id}", json={"name": None}, headers=admin_headers)

    assert resp.status_code == 422
    assert any(error["loc"] == ["body", "name"] for error in resp.json()["detail"])
    unchanged = await client.get(f"/merchants/{merchant_id}", headers=admin_headers)
    assert unchanged.status_code == 200
    assert unchanged.json() == original


async def test_patch_group_merchant_with_group_category(client):
    """Admin can update a group merchant's default category to a group category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    category_id = await seed_group_category(client, admin_headers, group_id, name="Test Groceries")
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Costco")

    resp = await client.patch(
        f"/merchants/{merchant_id}",
        json={"default_category_id": category_id},
        headers=admin_headers,
    )

    assert resp.status_code == 200
    assert resp.json()["default_category_id"] == category_id


async def test_patch_group_merchant_default_category_takes_a_system_or_the_admins_personal_category(client):
    """A group merchant's default category can be set to a system category or to the admin's own personal category."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Costco")
    system_category_id = await _get_system_category_id(client, admin_headers)
    personal_category_id = (await _create_category(client, admin_headers, name="Test Groceries")).json()["id"]

    with_system = await client.patch(f"/merchants/{merchant_id}", json={"default_category_id": system_category_id}, headers=admin_headers)
    with_personal = await client.patch(f"/merchants/{merchant_id}", json={"default_category_id": personal_category_id}, headers=admin_headers)

    assert with_system.status_code == 200
    assert with_system.json()["default_category_id"] == system_category_id
    assert with_personal.status_code == 200
    assert with_personal.json()["default_category_id"] == personal_category_id


async def test_patch_group_merchant_default_category_refuses_another_members_personal_category(client):
    """A personal category belongs to its owner, so an admin cannot give that category to a group merchant."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Costco")
    members_category_id = (await _create_category(client, member_headers, name="Member Groceries")).json()["id"]

    resp = await client.patch(f"/merchants/{merchant_id}", json={"default_category_id": members_category_id}, headers=admin_headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Category not found"
    stored = await client.get(f"/merchants/{merchant_id}", headers=admin_headers)
    assert stored.json()["default_category_id"] is None


async def test_patch_group_merchant_as_non_admin_returns_403(client):
    """Non-admin member cannot update a group merchant."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")

    resp = await client.patch(f"/merchants/{merchant_id}", json={"name": "Hacked"}, headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"


async def test_patch_group_merchant_non_member_returns_404(client):
    """Non-member cannot see or update a group merchant."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.patch(f"/merchants/{merchant_id}", json={"name": "Hacked"}, headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Merchant not found"


async def test_patch_group_merchant_rename_to_duplicate_returns_409(client):
    """Renaming a group merchant to an existing group merchant name returns 409."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await seed_group_merchant(client, admin_headers, group_id, "Costco")
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Walmart")

    resp = await client.patch(f"/merchants/{merchant_id}", json={"name": "Costco"}, headers=admin_headers)

    assert resp.status_code == 409
    assert "already exists" in resp.json()["detail"]

    # Verify the merchant was not mutated
    get_resp = await client.get(f"/merchants/{merchant_id}", headers=admin_headers)
    assert get_resp.json()["name"] == "Walmart"


# --- Group merchants: DELETE /merchants ---


async def test_delete_group_merchant_as_admin(client):
    """Admin can delete a group merchant."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "ToDelete")

    resp = await client.delete(f"/merchants/{merchant_id}", headers=admin_headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/merchants/{merchant_id}", headers=admin_headers)
    assert get_resp.status_code == 404


async def test_delete_group_merchant_as_non_admin_returns_403(client):
    """Non-admin member cannot delete a group merchant."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")

    resp = await client.delete(f"/merchants/{merchant_id}", headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"


async def test_delete_group_merchant_non_member_returns_404(client):
    """Non-member cannot see or delete a group merchant."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.delete(f"/merchants/{merchant_id}", headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Merchant not found"


async def test_delete_merchant_referenced_by_transaction_returns_409(client):
    """Deleting a merchant that has transactions referencing it returns 409."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    # Set up category, merchant, account, and a transaction referencing the merchant
    cat_resp = await client.post(
        "/categories",
        json={
            "name": "Test Groceries",
            "kind": "expense",
        },
        headers=headers,
    )
    category_id = cat_resp.json()["id"]

    merchant_resp = await _create_merchant(client, headers, name="Costco")
    merchant_id = merchant_resp.json()["id"]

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
            "merchant_id": merchant_id,
            "dt": "2026-03-15",
            "amount": -5000,
            "currency": "CAD",
        },
        headers=headers,
    )

    resp = await client.delete(f"/merchants/{merchant_id}", headers=headers)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Merchant is referenced by existing transactions"
