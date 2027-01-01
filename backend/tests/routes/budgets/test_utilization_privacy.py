"""Route tests for budget utilization endpoints."""

from datetime import UTC, datetime

import app.services.budgets.utilization.query_helpers as utilization_queries
from tests.routes.budgets._utilization_helpers import (
    _create_base_with_instance,
    _create_category,
    _create_transaction,
    _get_budget_utilization_entry,
)
from tests.routes.support.group_helpers import seed_account, setup_group_with_member, share_base_budget

# --- GET /base-budgets/{id}/utilizations — privacy guarantee ---


async def test_get_budget_utilization_returns_account_data_without_account_access(client):
    """READ on a base budget grants utilization access without any account permission

    A user with READ on the base budget but NO access to the underlying account
    can still see aggregated category totals. This is the headline feature of the
    endpoint: privacy-respecting monitoring. A parent can verify "the kids stayed
    under their grocery budget" without getting access to the individual transactions
    """
    owner_headers, member_headers, member_id, _ = await setup_group_with_member(client)
    account_id = await seed_account(client, owner_headers)
    groceries = await _create_category(client, owner_headers)
    base_id, budget_id = await _create_base_with_instance(client, owner_headers, category_ids=[groceries])
    assert (await _create_transaction(client, owner_headers, account_id, groceries, amount=-5000)).status_code == 201

    # The budget alone is shared, so the grant on it is what gives the access under test
    await share_base_budget(owner_headers, base_id, member_id, "read")

    # Verify the member CANNOT read the account or its transactions directly
    assert (await client.get(f"/accounts/{account_id}", headers=member_headers)).status_code == 404
    assert (await client.get("/transactions", headers=member_headers)).json() == []

    # But CAN read the budget utilization, which surfaces the aggregate
    data = await _get_budget_utilization_entry(client, member_headers, base_id, budget_id)
    assert data["total_spent"] == 5000
    assert data["categories"][0]["spent"] == 5000


async def test_shared_budget_spend_uses_owner_date_for_other_viewers(client, monkeypatch):
    """A Toronto reader sees the Tokyo owner's current-day spend, never tomorrow's."""
    owner_headers, member_headers, member_id, _ = await setup_group_with_member(client)
    assert (await client.patch("/me", json={"tz": "Asia/Tokyo"}, headers=owner_headers)).status_code == 200

    account_id = await seed_account(client, owner_headers)
    groceries = await _create_category(client, owner_headers)
    base_id, budget_id = await _create_base_with_instance(client, owner_headers, category_ids=[groceries])
    await _create_transaction(client, owner_headers, account_id, groceries, dt="2026-03-07", amount=-1000)
    await _create_transaction(client, owner_headers, account_id, groceries, dt="2026-03-08", amount=-2000)
    await _create_transaction(client, owner_headers, account_id, groceries, dt="2026-03-09", amount=-4000)
    await share_base_budget(owner_headers, base_id, member_id, "read")

    class FixedDateTime:
        @staticmethod
        def now(tz=None):
            instant = datetime(2026, 3, 7, 16, tzinfo=UTC)
            return instant.astimezone(tz) if tz else instant

    monkeypatch.setattr(utilization_queries, "datetime", FixedDateTime)
    data = await _get_budget_utilization_entry(client, member_headers, base_id, budget_id)
    assert data["total_spent"] == 3000
