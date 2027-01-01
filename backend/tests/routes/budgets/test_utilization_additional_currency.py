"""Route tests for budget utilization endpoints."""

from datetime import date
from decimal import Decimal

from app.models.currency import Currency
from tests.conftest import TestSession
from tests.routes.budgets._utilization_helpers import (
    _create_base_with_instance,
    _create_category,
    _create_transaction,
    _get_budget_utilization_entry,
    _seed_usd_currency,
)
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.group_helpers import add_partner, seed_shared_account
from tests.routes.support.transaction_helpers import _get_system_category_id

# --- GET /base-budgets/{id}/utilizations — more scope and currency coverage ---


async def test_get_budget_utilization_sums_the_owners_accounts_and_excludes_one_shared_with_them(client):
    """A budget sums across every account its owner has in the currency but excludes an account shared with them

    A regression that keyed the filter off a single account (rather than
    `owner_id == base_budget.owner_id`) would fail this
    """
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    chequing_id = (await _create_account(client, headers, name="Chequing")).json()["id"]
    savings_id = (await _create_account(client, headers, name="Savings", account_type="savings")).json()["id"]
    shared_account_id = await seed_shared_account(client, await add_partner(client, headers), headers, name="Joint")

    groceries = await _get_system_category_id(client, headers)

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
    )

    await _create_transaction(client, headers, chequing_id, groceries, amount=-3000)
    await _create_transaction(
        client,
        headers,
        savings_id,
        groceries,
        dt="2026-03-20",
        amount=-2500,
    )
    # Shared-account spend must not leak in
    shared_spend = await _create_transaction(
        client,
        headers,
        shared_account_id,
        groceries,
        dt="2026-03-22",
        amount=-9999,
    )
    assert shared_spend.status_code == 201

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 5500
    assert len(data["categories"]) == 1
    assert data["categories"][0]["spent"] == 5500


async def test_get_budget_utilization_three_currency_user_converts_all_account_currencies(client, monkeypatch):
    """A USD budget converts CAD and EUR account spend before summing."""
    from app.services.fx import FrankfurterProvider

    async def fake_get_rates(self, base, quote, start_date, end_date):
        if base == "CAD":
            return {date(2026, 3, 15): Decimal("0.75")}
        return {date(2026, 3, 20): Decimal("1.1")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await _seed_usd_currency()
    async with TestSession() as session:
        session.add(Currency(id="EUR", name="Euro", symbol="€", minor_unit_exponent=2))
        await session.commit()

    cad_account_id = (await _create_account(client, headers)).json()["id"]
    usd_account_id = (await _create_account(client, headers, name="USD Chequing", currency="USD")).json()["id"]
    eur_account_id = (await _create_account(client, headers, name="EUR Chequing", currency="EUR")).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, usd_budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
        base_overrides={"name": "USD Budget", "currency": "USD"},
    )

    await _create_transaction(client, headers, cad_account_id, groceries, amount=-4000)
    await _create_transaction(
        client,
        headers,
        usd_account_id,
        groceries,
        amount=-7000,
        currency="USD",
    )
    await _create_transaction(
        client,
        headers,
        eur_account_id,
        groceries,
        dt="2026-03-20",
        amount=-3500,
        currency="EUR",
    )

    data = await _get_budget_utilization_entry(client, headers, base_id, usd_budget_id)
    # 4000 CAD -> 3000 USD, 3500 EUR -> 3850 USD, plus 7000 USD
    assert data["total_spent"] == 13850
    assert data["categories"][0]["spent"] == 13850
    assert data["fx_status"] == {"state": "complete", "missing_pairs": [], "withheld_reason": None}
