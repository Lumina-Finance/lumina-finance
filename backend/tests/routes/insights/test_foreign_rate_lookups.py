"""Route tests that an insight looks up all its foreign amounts' rates in one call around their dates"""

from datetime import date, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest

from app.models.base import CategoryKind
from app.models.category import Category
from app.models.currency import Currency
from app.models.merchant import Merchant
from app.models.transaction import Transaction
from app.services.fx import FrankfurterProvider
from tests.conftest import TestSession
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.clock_helpers import freeze_profile_clock

MAY = {"from_date": "2026-05-01", "to_date": "2026-05-31"}


@pytest.mark.parametrize(
    ("path", "params"),
    [
        ("/insights/cash-flow", MAY),
        ("/insights/fund-flow", MAY),
        ("/insights/income-expense-breakdown", MAY),
        ("/insights/merchants", MAY),
        ("/insights/savings-rate-trend", {}),
    ],
)
async def test_insight_looks_up_rates_once_around_its_foreign_rows(client, freeze_now, monkeypatch, path, params):
    """US dollar spending on 12 and 15 May asks for one range from a week before the first to the last."""
    calls = []

    async def fake_get_rates(self, base, quote, start_date, end_date):
        calls.append((base, quote, start_date, end_date))
        return {start_date + timedelta(days=offset): Decimal("1.5") for offset in range((end_date - start_date).days + 1)}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", fake_get_rates)
    freeze_profile_clock(freeze_now)
    signup_resp = await _create_user(client)
    user_id = UUID(signup_resp.json()["user"]["id"])
    headers = _get_auth_header(signup_resp)
    async with TestSession() as session:
        session.add(Currency(id="USD", name="US Dollar", symbol="$", minor_unit_exponent=2))
        await session.commit()
    account_id = UUID((await _create_account(client, headers, name="US Chequing", currency="USD")).json()["id"])
    groceries = Category(id=uuid4(), owner_id=user_id, name="Groceries", kind=CategoryKind.EXPENSE)
    market = Merchant(id=uuid4(), owner_id=user_id, name="Market")
    async with TestSession() as session:
        session.add_all([groceries, market])
        await session.flush()
        session.add_all(
            Transaction(
                created_by_user_id=user_id,
                account_id=account_id,
                dt=day,
                category_id=groceries.id,
                merchant_id=market.id,
                amount=-1_000,
                currency="USD",
            )
            for day in (date(2026, 5, 12), date(2026, 5, 15))
        )
        await session.commit()
    calls.clear()

    resp = await client.get(path, params=params, headers=headers)

    assert resp.status_code == 200
    assert calls == [("USD", "CAD", date(2026, 5, 5), date(2026, 5, 15))]
