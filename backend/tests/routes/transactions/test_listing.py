from datetime import date, timedelta
from decimal import Decimal

from tests.routes.support import _create_user, _get_auth_header
from tests.routes.transactions._helpers import (
    _create_account,
    _create_transaction,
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
    """A page holding US dollar rows a century apart converts each at its own date's rate, without loading the rates between"""
    from app.services.fx import FrankfurterProvider

    calls = []

    async def fake_get_rates(self, base, quote, start_date, end_date):
        calls.append((base, quote, start_date, end_date))
        rate = Decimal("2") if end_date.year == 1900 else Decimal("1.4")
        return {end_date - timedelta(days=offset): rate for offset in range(3)}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)
    await _seed_usd_currency()
    headers, _, category_id = await _setup_user_with_deps(client)
    account_id = (await _create_account(client, headers, name="US Chequing", currency="USD")).json()["id"]
    for dt in ("1900-01-01", "1900-01-03", "2026-03-14", "2026-03-15"):
        await _create_transaction(client, headers, account_id, category_id, amount=-1_000, currency="USD", dt=dt)
    calls.clear()

    resp = await client.get("/transactions", headers=headers)

    assert resp.status_code == 200
    assert {row["dt"]: row["base_currency_amount"] for row in resp.json()} == {
        "1900-01-01": -2_000,
        "1900-01-03": -2_000,
        "2026-03-14": -1_400,
        "2026-03-15": -1_400,
    }
    assert calls == [
        ("USD", "CAD", date(2026, 3, 7), date(2026, 3, 15)),
        ("USD", "CAD", date(1899, 12, 25), date(1900, 1, 3)),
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
