"""What budget utilization does when the installed check refuses converting between currencies

One case of the table the dashboard net worth tests hold in full, for the user's own budget and for one shared with them
"""

from datetime import date
from decimal import Decimal

import pytest

from app.allowance_hook import AllowanceKind
from tests.routes.budgets._utilization_helpers import (
    _create_base_with_instance,
    _create_transaction,
    _get_budget_utilization_entry,
    _seed_usd_currency,
)
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.routes.support.group_helpers import add_partner, share_base_budget, user_id_of
from tests.routes.support.transaction_helpers import _get_system_category_id


@pytest.mark.parametrize(
    ("shared", "total_spent", "fx_status"),
    [
        pytest.param(
            False, 5000, {"state": "none", "missing_pairs": [], "withheld_reason": ALLOWANCE_REASON}, id="own-budget-leaves-out-us-dollars"
        ),
        pytest.param(True, 9500, {"state": "complete", "missing_pairs": [], "withheld_reason": None}, id="partners-budget-converts"),
    ],
)
async def test_budget_utilization_leaves_out_spending_in_another_currency_the_check_refuses_converting(
    client, monkeypatch, shared, total_spent, fx_status
):
    """Spending of 50.00 Canadian and 30.00 US dollars at 1.5 counts the Canadian alone in the user's own budget, and both in a partner's"""
    from app.services.fx import FrankfurterProvider

    async def fake_get_rates(self, base, quote, start_date, end_date):
        return {date(2026, 3, 15): Decimal("1.5")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)

    headers = _get_auth_header(await _create_user(client))
    await _seed_usd_currency()
    owner_headers = await add_partner(client, headers) if shared else headers
    cad_account_id = (await _create_account(client, owner_headers, name="CAD Chequing")).json()["id"]
    usd_account_id = (await _create_account(client, owner_headers, name="USD Chequing", currency="USD")).json()["id"]
    groceries = await _get_system_category_id(client, owner_headers)
    base_id, budget_id = await _create_base_with_instance(client, owner_headers, category_ids=[groceries])
    if shared:
        await share_base_budget(owner_headers, base_id, user_id_of(headers))
    await _create_transaction(client, owner_headers, cad_account_id, groceries, amount=-5000)
    await _create_transaction(client, owner_headers, usd_account_id, groceries, amount=-3000, currency="USD")
    install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})

    data = await _get_budget_utilization_entry(client, headers, base_id, budget_id)

    assert data["total_spent"] == total_spent
    assert data["fx_status"] == fx_status
