"""Route tests for budget utilization endpoints."""

from datetime import date, timedelta
from decimal import Decimal

from app.models.currency import Currency
from tests.conftest import TestSession
from tests.routes.budgets._utilization_helpers import (
    _create_base_with_instance,
    _create_budget_instance,
    _create_category,
    _create_transaction,
    _get_base_budget_utilizations,
    _get_budget_utilization_entry,
    _seed_usd_currency,
)
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.group_helpers import add_partner, seed_shared_account, share_base_budget
from tests.routes.support.transaction_helpers import _get_system_category_id

# --- GET /base-budgets/{id}/utilizations — currency and scope filtering ---


async def test_get_budget_utilization_converts_foreign_account_transactions(client, monkeypatch):
    """A CAD budget converts tracked USD-account spending into CAD."""
    from app.services.fx import FrankfurterProvider

    async def fake_get_rates(self, base, quote, start_date, end_date):
        return {date(2026, 3, 15): Decimal("1.5")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await _seed_usd_currency()

    cad_account_id = (await _create_account(client, headers)).json()["id"]
    usd_account_id = (await _create_account(client, headers, name="USD Chequing", currency="USD")).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
    )

    # Same tracked category, two account currencies — the USD row is converted
    # before being added to the CAD budget's utilization
    await _create_transaction(client, headers, cad_account_id, groceries, amount=-5000)
    await _create_transaction(client, headers, usd_account_id, groceries, amount=-3000, currency="USD")

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 9500
    assert data["fx_status"] == {"state": "complete", "missing_pairs": [], "withheld_reason": None}
    by_id = {c["category_id"]: c["spent"] for c in data["categories"]}
    assert by_id[groceries] == 9500


async def test_get_budget_utilization_looks_up_rates_only_around_its_spending(client, monkeypatch):
    """A budget with periods 25 years apart converts each at its own dates' rates, without loading the rates between"""
    from app.services.fx import FrankfurterProvider

    calls = []

    async def fake_get_rates(self, base, quote, start_date, end_date):
        calls.append((base, quote, start_date, end_date))
        rate = Decimal("2") if end_date.year == 2001 else Decimal("1.4")
        return {end_date - timedelta(days=offset): rate for offset in range(4)}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)
    headers = _get_auth_header(await _create_user(client))
    await _seed_usd_currency()
    account_id = (await _create_account(client, headers, name="USD Chequing", currency="USD")).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")
    base_id, old_budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
        instance_overrides={"period_start": "2001-03-01"},
    )
    new_budget = await _create_budget_instance(client, headers, base_id, period_start="2026-03-01")
    assert new_budget.status_code == 201, new_budget.text
    for dt in ("2001-03-05", "2001-03-08", "2026-03-12", "2026-03-15"):
        await _create_transaction(client, headers, account_id, groceries, amount=-1_000, currency="USD", dt=dt)
    calls.clear()

    resp = await _get_base_budget_utilizations(client, headers, base_id)

    assert resp.status_code == 200
    assert {entry["budget_id"]: entry["total_spent"] for entry in resp.json()} == {
        old_budget_id: 4_000,
        new_budget.json()["id"]: 2_800,
    }
    assert calls == [
        ("USD", "CAD", date(2026, 3, 5), date(2026, 3, 15)),
        ("USD", "CAD", date(2001, 2, 26), date(2001, 3, 8)),
    ]


async def test_get_budget_utilization_reports_incomplete_fx(client, monkeypatch):
    """Budget utilization skips unconverted foreign rows and reports missing pairs."""
    from app.services.fx import FrankfurterProvider, FxRateNotFoundError

    async def fake_get_rates(self, base, quote, start_date, end_date):
        if base == "USD":
            return {date(2026, 3, 15): Decimal("1.5")}
        raise FxRateNotFoundError()

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    async with TestSession() as session:
        session.add_all(
            [
                Currency(id="USD", name="US Dollar", symbol="$", minor_unit_exponent=2),
                Currency(id="ABC", name="Unsupported Test Currency", symbol="A", minor_unit_exponent=2),
            ]
        )
        await session.commit()

    usd_account_id = (await _create_account(client, headers, name="USD Chequing", currency="USD")).json()["id"]
    abc_account_id = (await _create_account(client, headers, name="ABC Chequing", currency="ABC")).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
    )

    await _create_transaction(client, headers, usd_account_id, groceries, amount=-3000, currency="USD")
    await _create_transaction(client, headers, abc_account_id, groceries, amount=-9000, currency="ABC")

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 4500
    assert data["categories"][0]["spent"] == 4500
    assert data["fx_status"] == {
        "state": "incomplete",
        "missing_pairs": [{"base": "ABC", "quote": "CAD"}],
        "withheld_reason": None,
    }


async def test_get_budget_utilization_excludes_transactions_in_an_account_shared_with_the_owner(client):
    """A budget must not pick up what its owner records in someone else's account

    The transaction route allows a user's own category in an account shared with
    them, so without a filter a budget tracking that category would include the
    other person's spending. The utilization query constrains accounts to those
    owned by the base budget's owner, blocking the leak
    """
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    own_account_id = (await _create_account(client, headers)).json()["id"]
    shared_account_id = await seed_shared_account(client, await add_partner(client, headers), headers)

    # The user's own category, used in both their account and the shared one
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
    )

    for account_id, amount in ((own_account_id, -5000), (shared_account_id, -3000)):
        assert (await _create_transaction(client, headers, account_id, groceries, amount=amount)).status_code == 201

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 5000
    by_id = {c["category_id"]: c["spent"] for c in data["categories"]}
    assert by_id[groceries] == 5000


async def test_get_budget_utilization_shared_budget_excludes_the_viewers_own_spending(client):
    """Someone a budget is shared with sees the owner's spending alone, never their own in the same category"""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    partner_headers = await add_partner(client, headers)
    groceries = await _get_system_category_id(client, headers)
    base_id, budget_id = await _create_base_with_instance(client, partner_headers, category_ids=[groceries])
    await share_base_budget(partner_headers, base_id, signup_resp.json()["user"]["id"])

    for spender_headers, amount in ((partner_headers, -3000), (headers, -9999)):
        account_id = (await _create_account(client, spender_headers)).json()["id"]
        assert (await _create_transaction(client, spender_headers, account_id, groceries, amount=amount)).status_code == 201

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 3000
    assert data["categories"][0]["spent"] == 3000


async def test_get_budget_utilization_non_base_currency_converts_other_currencies(client, monkeypatch):
    """A USD budget converts CAD-account spending into USD."""
    from app.services.fx import FrankfurterProvider

    async def fake_get_rates(self, base, quote, start_date, end_date):
        return {date(2026, 3, 15): Decimal("0.75")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await _seed_usd_currency()

    cad_account_id = (await _create_account(client, headers)).json()["id"]
    usd_account_id = (await _create_account(client, headers, name="USD Chequing", currency="USD")).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, usd_budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
        base_overrides={"name": "USD Groceries", "currency": "USD"},
    )

    # 4000 CAD converts to 3000 USD, then adds to 7000 USD same-currency spend
    await _create_transaction(client, headers, cad_account_id, groceries, amount=-4000)
    await _create_transaction(client, headers, usd_account_id, groceries, amount=-7000, currency="USD")

    data = await _get_budget_utilization_entry(client, headers, base_id, usd_budget_id)
    assert data["total_spent"] == 10000
    assert data["categories"][0]["spent"] == 10000
    assert data["fx_status"] == {"state": "complete", "missing_pairs": [], "withheld_reason": None}


async def test_get_budget_utilization_converts_when_no_account_matches_budget_currency(client, monkeypatch):
    """A USD budget can still count CAD-account spending through FX conversion."""
    from app.services.fx import FrankfurterProvider

    async def fake_get_rates(self, base, quote, start_date, end_date):
        return {date(2026, 3, 15): Decimal("0.75")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await _seed_usd_currency()

    # Only a CAD account exists, but the budget is in USD
    cad_account_id = (await _create_account(client, headers)).json()["id"]
    groceries = await _create_category(client, headers, name="Test Groceries")

    base_id, budget_id = await _create_base_with_instance(
        client,
        headers,
        category_ids=[groceries],
        base_overrides={"name": "USD Vacation", "currency": "USD"},
    )

    # CAD spending exists and is converted into the USD budget currency
    await _create_transaction(client, headers, cad_account_id, groceries, amount=-5000)

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)
    assert data["total_spent"] == 3750
    assert data["categories"][0]["category_id"] == groceries
    assert data["categories"][0]["spent"] == 3750
    assert data["fx_status"] == {"state": "complete", "missing_pairs": [], "withheld_reason": None}
