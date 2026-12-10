from datetime import UTC, datetime

import pytest

from tests.routes.dashboard._helpers import _create_category, _create_merchant, _create_transaction, _FixedClock
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.bank_sync_helpers import BANK_DATE, _record_bank_source
from tests.routes.support.query_helpers import _get_with_selects

# The bank source names the provider it came through, so the fake one is installed
pytestmark = pytest.mark.usefixtures("fake_provider")


async def test_recent_activity_carries_each_transactions_bank_source(client, monkeypatch):
    """The dashboard marks a bank-imported transaction the way the transaction list does"""
    from app.routes import dashboard as dashboard_routes

    monkeypatch.setattr(dashboard_routes, "datetime", _FixedClock(datetime(2026, 10, 4, 16, 0, tzinfo=UTC)))
    headers = _get_auth_header(await _create_user(client))
    account_id = (await _create_account(client, headers, name="Everyday")).json()["id"]
    category_id = (await _create_category(client, headers)).json()["id"]
    manual = await _create_transaction(client, headers, account_id, category_id, dt="2026-10-02", amount=-3000)
    imported = await _create_transaction(client, headers, account_id, category_id, dt=BANK_DATE.isoformat(), amount=-1000)
    await _record_bank_source(imported.json()["id"], bank_amount=-1250)

    body, selects = await _get_with_selects(client, "/dashboard/recent-activity", headers)

    sources = {row["id"]: row["bank_source"] for row in body["recent_transactions"]}
    # The sources come in the read of the recent transactions themselves
    assert [statement.startswith("SELECT transactions.") for statement in selects if "bank_transactions" in statement] == [True]
    assert sources[manual.json()["id"]] is None
    assert sources[imported.json()["id"]]["provider_name"] == "Fake Bank"
    assert sources[imported.json()["id"]]["bank_values"]["amount"] == -1250
    assert sources[imported.json()["id"]]["edited_fields"] == ["amount"]


async def test_recent_activity_lists_a_split_transaction_once_with_its_parts_inside(client, monkeypatch):
    """A $120 run split into $80 and $40 shows once, carrying both parts, so the widget names the split as the list does"""
    from app.routes import dashboard as dashboard_routes

    monkeypatch.setattr(dashboard_routes, "datetime", _FixedClock(datetime(2026, 10, 4, 16, 0, tzinfo=UTC)))
    headers = _get_auth_header(await _create_user(client))
    account_id = (await _create_account(client, headers, name="Everyday")).json()["id"]
    groceries_id = (await _create_category(client, headers)).json()["id"]
    household_id = (await _create_category(client, headers, name="Household")).json()["id"]
    merchant_id = (await _create_merchant(client, headers)).json()["id"]
    parts = [
        {"category_id": groceries_id, "merchant_id": merchant_id, "amount": -8000},
        {"category_id": household_id, "merchant_id": merchant_id, "amount": -4000},
    ]
    split = await _create_transaction(
        client, headers, account_id, groceries_id, dt="2026-10-02", amount=-12000, merchant_id=merchant_id, parts=parts
    )
    assert split.status_code == 201, split.text

    resp = await client.get("/dashboard/recent-activity", headers=headers)

    assert resp.status_code == 200, resp.text
    rows = resp.json()["recent_transactions"]
    assert [(row["id"], row["is_split"]) for row in rows] == [(split.json()["id"], True)]
    assert [(part["category_id"], part["amount"]) for part in rows[0]["parts"]] == [(groceries_id, -8000), (household_id, -4000)]
