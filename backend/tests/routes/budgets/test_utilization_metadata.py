"""Route tests for budget utilization endpoints."""

from tests.routes.budgets._utilization_helpers import (
    _create_base_with_instance,
    _create_category,
    _create_transaction,
    _get_budget_utilization_entry,
)
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.group_helpers import seed_shared_account, setup_group_with_member
from tests.routes.support.transaction_helpers import _get_system_category_id

# --- GET /base-budgets/{id}/utilizations — metadata and edge cases ---


async def test_get_budget_utilization_with_one_week_period(client):
    """A one-week budget bounds aggregation to exactly 7 days."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    account_id = (await _create_account(client, headers)).json()["id"]
    groceries = await _create_category(client, headers)

    # Weekly budget: Mon Mar 2 → Sun Mar 8
    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
        base_overrides={"recurrence_freq": "weekly", "recurrence_weekday": 0, "recurrence_dom": None},
        instance_overrides={"period_start": "2026-03-02"},
    )

    # Inside the week (kept), day before (excluded), day after (excluded)
    await _create_transaction(client, headers, account_id, groceries, dt="2026-03-05", amount=-5000)
    await _create_transaction(client, headers, account_id, groceries, dt="2026-03-01", amount=-9999)
    await _create_transaction(client, headers, account_id, groceries, dt="2026-03-09", amount=-9999)

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 5000
    assert data["categories"][0]["category_id"] == groceries
    assert data["categories"][0]["spent"] == 5000


async def test_get_budget_utilization_echoes_overall_limit_when_set(client):
    """The budget's overall_limit is echoed in the response."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        instance_overrides={"overall_limit": 200000},
    )

    entry = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert entry["overall_limit"] == 200000


async def test_get_budget_utilization_includes_transactions_from_archived_accounts(client):
    """Archiving an account does not retroactively erase its historical spend from a budget."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    account_resp = await _create_account(client, headers)
    account_id = account_resp.json()["id"]
    groceries = await _create_category(client, headers)

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
    )

    await _create_transaction(client, headers, account_id, groceries, amount=-5000)

    # Archive the account after the transaction is recorded
    archive_resp = await client.patch(
        f"/accounts/{account_id}",
        json={"is_archived": True},
        headers=headers,
    )
    assert archive_resp.status_code == 200
    # Verify the archive actually took effect — if the field were renamed or the
    # PATCH became a no-op, this test would otherwise pass for the wrong reason
    account_resp = await client.get(f"/accounts/{account_id}", headers=headers)
    assert account_resp.json()["is_archived"] is True

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 5000
    assert data["categories"][0]["category_id"] == groceries
    assert data["categories"][0]["spent"] == 5000


async def test_get_budget_utilization_includes_transactions_others_record_in_the_owners_account(client):
    """What someone with write access records in the owner's account counts toward the owner's budget."""
    owner_headers, member_headers, _, _ = await setup_group_with_member(client)
    account_id = await seed_shared_account(client, owner_headers, member_headers)
    groceries = await _get_system_category_id(client, owner_headers)
    base_id, budget_id = await _create_base_with_instance(client, owner_headers, category_ids=[groceries])

    for headers, amount in ((owner_headers, -3000), (member_headers, -2000)):
        assert (await _create_transaction(client, headers, account_id, groceries, amount=amount)).status_code == 201

    data = await _get_budget_utilization_entry(client, owner_headers, base_id, budget_id)
    assert data["total_spent"] == 5000
    assert data["categories"][0]["category_id"] == groceries
    assert data["categories"][0]["spent"] == 5000
