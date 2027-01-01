"""Tests for transactions in an account its owner shares with a member of their group

Cross-user isolation holds even when users belong to the same group, until one of them shares an account
"""

import uuid

import pytest

from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from tests.conftest import TestSession
from tests.routes.support import _create_user, _get_auth_header, _get_system_merchant_id, sign_up_confirmed
from tests.routes.support.group_account_helpers import _setup_group_with_shared_account
from tests.routes.support.group_helpers import (
    create_group,
    remove_member,
    seed_account,
    seed_group_category,
    seed_group_member,
    seed_group_merchant,
    seed_group_tag,
    share_account,
)

# --- Helpers ---


async def _create_account(client, headers, **overrides):
    """Create an account via POST /accounts

    Defaults: account_type="checking", name="Main Chequing", currency="CAD"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {
        "account_kind": "asset",
        "account_type": "checking",
        "name": "Main Chequing",
        "currency": "CAD",
        **overrides,
    }
    return await client.post("/accounts", json=payload, headers=headers)


async def _create_category(client, headers, **overrides):
    """Create a category via POST /categories

    Defaults: name="Test Groceries", kind="expense"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {"name": "Test Groceries", "kind": "expense", **overrides}
    return await client.post("/categories", json=payload, headers=headers)


async def _create_transaction(client, headers, account_id, category_id, **overrides):
    """Create a transaction via POST /transactions

    Defaults: dt="2026-03-15", amount=-5000, currency="CAD"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        account_id: UUID of the account to attach the transaction to
        category_id: UUID of the category to assign
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {
        "account_id": account_id,
        "category_id": category_id,
        "dt": "2026-03-15",
        "amount": -5000,
        "currency": "CAD",
        **overrides,
    }

    # The route requires a merchant, so a test that does not care which one gets the shared Myself
    if "merchant_id" not in payload:
        payload["merchant_id"] = await _get_system_merchant_id(client, headers)
    return await client.post("/transactions", json=payload, headers=headers)


async def _get_system_category_id(client, headers, name="Groceries"):
    """Return the ID for a seeded system category."""
    resp = await client.get("/categories", headers=headers)
    return next(category["id"] for category in resp.json() if category["name"] == name)


async def _setup_group_with_two_members(client):
    """Seed two users in the same group, each with their own account and category

    User 1 is the group owner (admin). User 2 is added as a regular member

    Args:
        client: The async test client

    Returns:
        Tuple of (user1_headers, user1_account_id, user1_category_id,
                  user2_headers, user2_account_id, user2_category_id,
                  group_id)
    """
    # User 1 — group owner
    signup1 = await _create_user(client)
    headers1 = _get_auth_header(signup1)
    acct1 = await _create_account(client, headers1, name="User1 Chequing")
    cat1 = await _create_category(client, headers1, name="User1 Groceries")

    # Create group
    group_id = await create_group(client, headers1)

    # User 2 — group member
    signup2 = await sign_up_confirmed(
        client,
        {
            "email": "other@example.com",
            "password": "SecurePassword123!",
            "first_name": "Other",
            "tz": "America/Toronto",
            "base_currency": "CAD",
        },
    )
    headers2 = _get_auth_header(signup2)
    user2_id = signup2.json()["user"]["id"]
    acct2 = await _create_account(client, headers2, name="User2 Chequing")
    cat2 = await _create_category(client, headers2, name="User2 Groceries")

    # Add user 2 to group
    await seed_group_member(group_id, user2_id)

    return (
        headers1,
        acct1.json()["id"],
        cat1.json()["id"],
        headers2,
        acct2.json()["id"],
        cat2.json()["id"],
        group_id,
    )


# --- Cross-user isolation within a group ---


async def test_group_member_cannot_list_other_members_transactions(client):
    """Group members cannot see each other's personal transactions."""
    h1, acct1, cat1, h2, acct2, cat2, _ = await _setup_group_with_two_members(client)

    await _create_transaction(client, h1, acct1, cat1, amount=-1000)
    await _create_transaction(client, h2, acct2, cat2, amount=-2000)

    resp1 = await client.get("/transactions", headers=h1)
    resp2 = await client.get("/transactions", headers=h2)

    assert len(resp1.json()) == 1
    assert resp1.json()[0]["amount"] == -1000
    assert len(resp2.json()) == 1
    assert resp2.json()[0]["amount"] == -2000


async def test_group_member_cannot_get_other_members_transaction(client):
    """Group member cannot retrieve another member's transaction by ID."""
    h1, acct1, cat1, h2, _, _, _ = await _setup_group_with_two_members(client)

    create_resp = await _create_transaction(client, h1, acct1, cat1)
    txn_id = create_resp.json()["id"]

    resp = await client.get(f"/transactions/{txn_id}", headers=h2)
    assert resp.status_code == 404


async def test_group_member_cannot_patch_other_members_transaction(client):
    """Group member cannot update another member's transaction."""
    h1, acct1, cat1, h2, _, _, _ = await _setup_group_with_two_members(client)

    create_resp = await _create_transaction(client, h1, acct1, cat1)
    txn_id = create_resp.json()["id"]

    resp = await client.patch(f"/transactions/{txn_id}", json={"amount": -9999}, headers=h2)
    assert resp.status_code == 404


async def test_group_member_cannot_delete_other_members_transaction(client):
    """Group member cannot delete another member's transaction."""
    h1, acct1, cat1, h2, _, _, _ = await _setup_group_with_two_members(client)

    create_resp = await _create_transaction(client, h1, acct1, cat1)
    txn_id = create_resp.json()["id"]

    resp = await client.delete(f"/transactions/{txn_id}", headers=h2)
    assert resp.status_code == 404


async def test_group_member_cannot_create_transaction_on_other_members_account(client):
    """Group member cannot create a transaction on another member's personal account."""
    _, acct1, _, h2, _, cat2, _ = await _setup_group_with_two_members(client)

    resp = await _create_transaction(client, h2, acct1, cat2)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Account not found"


# --- Group account transactions with permissions ---


async def _create_merchant(client, headers, **overrides):
    """Create a merchant via POST /merchants

    Defaults: name="Costco"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {"name": "Costco", **overrides}
    return await client.post("/merchants", json=payload, headers=headers)


async def test_create_transaction_on_shared_account_as_its_owner(client):
    """The owner can create a transaction on an account they share."""
    admin_headers, _, _, _, account_id, category_id, merchant_id = await _setup_group_with_shared_account(client)

    resp = await _create_transaction(
        client,
        admin_headers,
        account_id,
        category_id,
        merchant_id=merchant_id,
    )

    assert resp.status_code == 201
    assert resp.json()["account_id"] == account_id
    assert resp.json()["category_id"] == category_id
    assert resp.json()["merchant_id"] == merchant_id


async def test_create_transaction_on_shared_account_with_write_permission(client):
    """Member with write permission can create a transaction on a shared account."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, merchant_id = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")

    resp = await _create_transaction(
        client,
        member_headers,
        account_id,
        category_id,
        merchant_id=merchant_id,
    )

    assert resp.status_code == 201
    assert resp.json()["account_id"] == account_id


async def test_create_transaction_on_shared_account_read_only_returns_403(client):
    """Member with read-only permission cannot create a transaction."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "read")

    resp = await _create_transaction(client, member_headers, account_id, category_id)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Insufficient permissions"


async def test_create_transaction_on_shared_account_no_permission_returns_404(client):
    """Member with no permission cannot create a transaction on a shared account."""
    _, member_headers, _, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)

    resp = await _create_transaction(client, member_headers, account_id, category_id)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Account not found"


async def _seed_group_records(client, headers, group_id) -> dict:
    """Seed a category, merchant and tag belonging to a group, as the transaction fields naming them"""
    return {
        "category_id": await seed_group_category(client, headers, group_id, name="Games"),
        "merchant_id": await seed_group_merchant(client, headers, group_id),
        "tag_ids": [await seed_group_tag(client, headers, group_id, "Shared Trip")],
    }


@pytest.mark.parametrize(
    ("field", "detail"),
    [("category_id", "Category not found"), ("merchant_id", "Merchant not found"), ("tag_ids", "Tag not found")],
)
async def test_create_transaction_with_a_record_belonging_to_a_group_returns_422(client, field, detail):
    """Neither the owner nor someone with write access can put a group's category, merchant or tag on a new transaction."""
    setup = await _setup_group_with_shared_account(client)
    admin_headers, member_headers, member_user_id, group_id, account_id, category_id, merchant_id = setup
    await share_account(admin_headers, account_id, member_user_id, "write")
    records = await _seed_group_records(client, admin_headers, group_id)
    fields = {"category_id": category_id, "merchant_id": merchant_id, field: records[field]}

    for headers in (admin_headers, member_headers):
        resp = await _create_transaction(client, headers, account_id, **fields)

        assert (resp.status_code, resp.json()["detail"]) == (422, detail)


@pytest.mark.parametrize("in_bulk", [False, True])
async def test_transaction_keeps_the_records_of_a_group_it_already_has(client, in_bulk):
    """A transaction a group's account held before keeps the group's category, merchant and tag when other fields are saved."""
    admin_headers, _, _, group_id, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    txn_id = (await _create_transaction(client, admin_headers, account_id, category_id)).json()["id"]
    records = await _seed_group_records(client, admin_headers, group_id)
    async with TestSession() as session:
        txn = await session.get(Transaction, uuid.UUID(txn_id))
        txn.category_id, txn.merchant_id = uuid.UUID(records["category_id"]), uuid.UUID(records["merchant_id"])
        session.add(TransactionTag(transaction_id=txn.id, tag_id=uuid.UUID(records["tag_ids"][0])))
        await session.commit()

    if in_bulk:
        resp = await client.patch("/transactions/bulk", json={"transaction_ids": [txn_id], "notes": "Kept"}, headers=admin_headers)
    else:
        resp = await client.patch(f"/transactions/{txn_id}", json={**records, "notes": "Kept"}, headers=admin_headers)

    assert resp.status_code == 200, resp.text
    saved = (await client.get(f"/transactions/{txn_id}", headers=admin_headers)).json()
    assert saved["notes"] == "Kept"
    assert {field: saved[field] for field in records} == records


async def test_list_transactions_includes_shared_account_transactions(client):
    """Member with read permission sees transactions in the account."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "read")

    # Admin creates a transaction on the shared account
    await _create_transaction(client, admin_headers, account_id, category_id, amount=-3000)

    # Member should see it
    resp = await client.get("/transactions", headers=member_headers)

    assert resp.status_code == 200
    assert len(resp.json()) == 1
    assert resp.json()[0]["amount"] == -3000
    assert resp.json()[0]["account_id"] == account_id


async def test_update_transaction_on_shared_account_requires_write(client):
    """Member with read-only permission cannot update a transaction in it."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "read")

    create_resp = await _create_transaction(client, admin_headers, account_id, category_id)
    txn_id = create_resp.json()["id"]

    resp = await client.patch(f"/transactions/{txn_id}", json={"amount": -9999}, headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Insufficient permissions"


async def test_delete_transaction_on_shared_account_requires_write(client):
    """Member with read-only permission cannot delete a transaction in it."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "read")

    create_resp = await _create_transaction(client, admin_headers, account_id, category_id)
    txn_id = create_resp.json()["id"]

    resp = await client.delete(f"/transactions/{txn_id}", headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Insufficient permissions"


async def test_update_transaction_on_shared_account_with_write_permission(client):
    """Member with write permission can update a transaction in it."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")

    create_resp = await _create_transaction(client, admin_headers, account_id, category_id)
    txn_id = create_resp.json()["id"]

    resp = await client.patch(f"/transactions/{txn_id}", json={"amount": -9999}, headers=member_headers)

    assert resp.status_code == 200
    assert resp.json()["amount"] == -9999


async def test_delete_transaction_on_shared_account_with_write_permission(client):
    """Member with write permission can delete a transaction in it."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")

    create_resp = await _create_transaction(client, admin_headers, account_id, category_id)
    txn_id = create_resp.json()["id"]

    resp = await client.delete(f"/transactions/{txn_id}", headers=member_headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/transactions/{txn_id}", headers=admin_headers)
    assert get_resp.status_code == 404


async def test_create_transaction_with_other_users_personal_category_returns_422(client):
    """Cannot use another member's personal category on a shared account."""
    admin_headers, member_headers, member_user_id, _, account_id, _, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")

    # Admin's personal category (not group-scoped)
    admin_personal_cat = await _create_category(client, admin_headers, name="Admin Personal", kind="expense")
    admin_cat_id = admin_personal_cat.json()["id"]

    # Member tries to use admin's personal category
    resp = await _create_transaction(client, member_headers, account_id, admin_cat_id)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Category not found"


# --- Transactions on archived shared accounts ---


async def test_create_transaction_on_archived_shared_account_returns_422(client):
    """Admin cannot create a transaction on an archived shared account."""
    admin_headers, _, _, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)

    archive_resp = await client.patch(
        f"/accounts/{account_id}",
        json={"is_archived": True},
        headers=admin_headers,
    )
    assert archive_resp.status_code == 200

    resp = await _create_transaction(client, admin_headers, account_id, category_id)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Account is archived"


async def test_create_transaction_on_archived_shared_account_with_write_permission_returns_422(client):
    """A write-granted member cannot create on an archived shared account."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")

    archive_resp = await client.patch(
        f"/accounts/{account_id}",
        json={"is_archived": True},
        headers=admin_headers,
    )
    assert archive_resp.status_code == 200

    resp = await _create_transaction(client, member_headers, account_id, category_id)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Account is archived"


async def test_move_transaction_to_archived_shared_account_returns_422(client):
    """Moving a transaction onto an archived shared account is rejected."""
    admin_headers, _, _, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)

    archived_account_id = await seed_account(client, admin_headers, name="Joint Savings")
    archive_resp = await client.patch(
        f"/accounts/{archived_account_id}",
        json={"is_archived": True},
        headers=admin_headers,
    )
    assert archive_resp.status_code == 200

    create_resp = await _create_transaction(client, admin_headers, account_id, category_id)
    txn_id = create_resp.json()["id"]

    resp = await client.patch(
        f"/transactions/{txn_id}",
        json={"account_id": archived_account_id},
        headers=admin_headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Account is archived"


# --- PATCH /transactions/bulk across group boundaries ---


async def test_bulk_update_on_shared_account_requires_write(client):
    """One read-only row refuses the whole request before a writable row changes."""
    admin_headers, member_headers, member_user_id, _, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "read")

    read_only_id = (await _create_transaction(client, admin_headers, account_id, category_id, amount=-1200)).json()["id"]
    personal_account_id = (await _create_account(client, member_headers, name="Member Chequing")).json()["id"]
    personal_category_id = (await _create_category(client, member_headers, name="Member Groceries", kind="expense")).json()["id"]
    writable_id = (
        await _create_transaction(
            client,
            member_headers,
            personal_account_id,
            personal_category_id,
            amount=-1200,
        )
    ).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [writable_id, read_only_id], "notes": "Should not be saved"},
        headers=member_headers,
    )

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Insufficient permissions"
    assert (await client.get(f"/transactions/{writable_id}", headers=member_headers)).json()["notes"] is None
    assert (await client.get(f"/transactions/{read_only_id}", headers=member_headers)).json()["notes"] is None


async def test_bulk_update_refuses_a_move_into_a_read_only_shared_account(client):
    """A readable account cannot receive a transaction without write permission."""
    admin_headers, member_headers, member_user_id, _, shared_account_id, _, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, shared_account_id, member_user_id, "read")
    personal_account_id = (await _create_account(client, member_headers, name="Member Chequing")).json()["id"]
    personal_category_id = (await _create_category(client, member_headers, name="Member Groceries", kind="expense")).json()["id"]
    transaction_id = (
        await _create_transaction(
            client,
            member_headers,
            personal_account_id,
            personal_category_id,
            amount=-1200,
        )
    ).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [transaction_id], "account_id": shared_account_id},
        headers=member_headers,
    )

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Insufficient permissions"
    detail = await client.get(f"/transactions/{transaction_id}", headers=member_headers)
    assert detail.json()["account_id"] == personal_account_id


async def test_bulk_update_allows_a_read_only_shared_account_as_the_far_side(client):
    """A readable account may be recorded as From when the writable row remains where it is."""
    admin_headers, member_headers, member_user_id, _, shared_account_id, _, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, shared_account_id, member_user_id, "read")
    personal_account_id = (await _create_account(client, member_headers, name="Member Chequing")).json()["id"]
    transfer_category_id = await _get_system_category_id(client, member_headers, "Transfer")
    transaction_id = (
        await _create_transaction(
            client,
            member_headers,
            personal_account_id,
            transfer_category_id,
            amount=4000,
            counterparty_account_scope="outside",
        )
    ).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={
            "transaction_ids": [transaction_id],
            "transfer_from": {"scope": "tracked", "account_id": shared_account_id},
        },
        headers=member_headers,
    )

    assert resp.status_code == 200
    detail = await client.get(f"/transactions/{transaction_id}", headers=member_headers)
    assert detail.json()["account_id"] == personal_account_id
    assert detail.json()["counterparty_account_id"] == shared_account_id


async def test_bulk_update_with_group_category_returns_422(client):
    """A group's category can't be chosen for the selected transactions."""
    admin_headers, _, _, group_id, account_id, category_id, _ = await _setup_group_with_shared_account(client)
    group_category_id = await seed_group_category(client, admin_headers, group_id)
    txn_id = (await _create_transaction(client, admin_headers, account_id, category_id)).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [txn_id], "category_id": group_category_id},
        headers=admin_headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Category not found"


async def test_bulk_update_refuses_a_row_using_a_category_the_caller_cannot_read(client):
    """A shared row can carry the personal category of whoever recorded it, which nobody else reads."""
    admin_headers, member_headers, member_user_id, _, account_id, _, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, account_id, member_user_id, "write")
    admin_personal_category = (await _create_category(client, admin_headers, name="Admin Only", kind="expense")).json()["id"]
    txn_id = (await _create_transaction(client, admin_headers, account_id, admin_personal_category)).json()["id"]
    merchant_id = (await _create_merchant(client, member_headers, name="Member Costco")).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [txn_id], "merchant_id": merchant_id},
        headers=member_headers,
    )

    assert resp.status_code == 422
    assert "cannot open" in resp.json()["detail"]


async def test_bulk_update_refuses_a_transfer_recording_an_account_now_out_of_reach(client):
    """Losing access to the account a transfer records refuses the edit, as a single edit does."""
    admin_headers, member_headers, member_user_id, group_id, shared_account_id, _, _ = await _setup_group_with_shared_account(client)
    await share_account(admin_headers, shared_account_id, member_user_id, "read")
    member_account_id = (await _create_account(client, member_headers, name="Member Chequing")).json()["id"]
    categories = await client.get("/categories", headers=member_headers)
    transfer_id = next(row["id"] for row in categories.json() if row["name"] == "Transfer")
    txn_id = (
        await _create_transaction(
            client,
            member_headers,
            member_account_id,
            transfer_id,
            counterparty_account_scope="tracked",
            counterparty_account_id=shared_account_id,
        )
    ).json()["id"]
    merchant_id = (await _create_merchant(client, member_headers, name="Member Costco")).json()["id"]

    await remove_member(group_id, member_user_id)

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [txn_id], "merchant_id": merchant_id},
        headers=member_headers,
    )

    assert resp.status_code == 422
    assert "no longer open" in resp.json()["detail"]
