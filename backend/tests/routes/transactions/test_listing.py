from datetime import date, timedelta
from decimal import Decimal

from tests.routes.support import _create_user, _get_auth_header
from tests.routes.transactions._helpers import (
    _create_account,
    _create_transaction,
    _seed_jpy_currency,
    _seed_usd_currency,
    _setup_user_with_deps,
)

# --- GET /transactions ---


async def test_list_transactions_returns_empty_list(client):
    """User with no transactions gets an empty list."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get("/transactions", headers=headers)

    assert resp.status_code == 200
    assert resp.json() == []


async def test_list_transactions_returns_user_transactions(client):
    """User sees their own transactions and not another user's."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _create_transaction(client, headers, account_id, category_id, amount=-1000)
    await _create_transaction(client, headers, account_id, category_id, amount=-2000)

    other_headers, other_acct, other_cat = await _setup_user_with_deps(client, email="other@example.com", name_prefix="Other")
    await _create_transaction(client, other_headers, other_acct, other_cat)

    resp = await client.get("/transactions", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 2
    amounts = {t["amount"] for t in data}
    assert amounts == {-1000, -2000}


async def test_list_transactions_looks_up_rates_only_around_its_rows(client, monkeypatch):
    """Yen rows a century apart on a US dollar account convert to both currencies at their own dates' rates, without the rates between"""
    from app.services.fx import FrankfurterProvider

    calls = []
    rates = {("USD", 1900): Decimal("0.02"), ("USD", 2026): Decimal("0.01"), ("CAD", 1900): Decimal("0.04"), ("CAD", 2026): Decimal("0.03")}

    async def fake_get_rates(self, base, quote, start_date, end_date):
        calls.append((base, quote, start_date, end_date))
        return {end_date - timedelta(days=offset): rates[(quote, end_date.year)] for offset in range(3)}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)
    await _seed_usd_currency()
    await _seed_jpy_currency()
    headers, _, category_id = await _setup_user_with_deps(client)
    account_id = (await _create_account(client, headers, name="US Chequing", currency="USD")).json()["id"]
    for dt in ("1900-01-01", "1900-01-03", "2026-03-14", "2026-03-15"):
        created = await _create_transaction(client, headers, account_id, category_id, amount=-1_000, currency="JPY", fx_rate=0.01, dt=dt)
        assert created.status_code == 201, created.text
    calls.clear()

    resp = await client.get("/transactions", headers=headers)

    assert resp.status_code == 200

    # 1,000 yen is 20.00 USD and 40.00 CAD in 1900, then 10.00 USD and 30.00 CAD in 2026
    assert {row["dt"]: (row["account_amount"], row["base_currency_amount"]) for row in resp.json()} == {
        "1900-01-01": (-2_000, -4_000),
        "1900-01-03": (-2_000, -4_000),
        "2026-03-14": (-1_000, -3_000),
        "2026-03-15": (-1_000, -3_000),
    }
    assert calls == [
        ("JPY", quote, start_date, end_date)
        for start_date, end_date in ((date(2026, 3, 7), date(2026, 3, 15)), (date(1899, 12, 25), date(1900, 1, 3)))
        for quote in ("CAD", "USD")
    ]


async def test_list_transactions_includes_archived_accounts_unscoped(client):
    """Default transaction list includes archived-account history."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    archived_account_id = (await _create_account(client, headers, name="Archived")).json()["id"]

    await _create_transaction(client, headers, account_id, category_id, amount=-1000)
    await _create_transaction(client, headers, archived_account_id, category_id, amount=-9000)
    await _create_transaction(client, headers, archived_account_id, category_id, amount=9000)
    archive_resp = await client.patch(f"/accounts/{archived_account_id}", json={"is_archived": True}, headers=headers)
    assert archive_resp.status_code == 200

    resp = await client.get("/transactions", headers=headers)

    assert resp.status_code == 200
    assert {txn["amount"] for txn in resp.json()} == {-1000, -9000, 9000}


async def test_list_transactions_explicit_archived_account_is_allowed(client):
    """Directly filtering by an archived account still exposes its transactions."""
    headers, _, category_id = await _setup_user_with_deps(client)
    archived_account_id = (await _create_account(client, headers, name="Archived")).json()["id"]

    await _create_transaction(client, headers, archived_account_id, category_id, amount=-9000)
    await _create_transaction(client, headers, archived_account_id, category_id, amount=9000)
    archive_resp = await client.patch(f"/accounts/{archived_account_id}", json={"is_archived": True}, headers=headers)
    assert archive_resp.status_code == 200

    resp = await client.get(f"/transactions?account_id={archived_account_id}", headers=headers)

    assert resp.status_code == 200
    assert {txn["amount"] for txn in resp.json()} == {-9000, 9000}


async def test_list_transactions_without_auth_returns_401(client):
    """GET /transactions without an Authorization header returns 401."""
    resp = await client.get("/transactions")
    assert resp.status_code == 401
