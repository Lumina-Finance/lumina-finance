"""Route tests that totals in the user's base currency are summed by the database, not converted a day at a time

Guards a large account's reports, which slowed with every day of transactions when each day's total in the
base currency was sent back to be converted as itself and added up one at a time
"""

from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest

from app.models.base import CategoryKind
from app.models.category import Category
from app.models.merchant import Merchant
from app.models.transaction import Transaction
from app.services.fx import FxConverter
from tests.conftest import TestSession
from tests.routes.support import _create_account, _create_user, _get_auth_header
from tests.routes.support.clock_helpers import freeze_profile_clock

# The days of May 2026 the seeded transactions fall on, one expense and one income a day
SEEDED_DAYS = 30
FIRST_DAY = date(2026, 5, 1)
MAY = {"from_date": "2026-05-01", "to_date": "2026-05-31"}

# Each route with the most conversions in the base currency it may make for two accounts each holding
# one expense and one income category. Category totals convert once a category and account for every
# query reading them, never once a day. The overview's daily cash flow converts each day's inflow and
# outflow once for both accounts together, its largest outflows convert one candidate a day for each
# account, and its category totals add two more
ROUTE_CONVERSION_LIMITS = (
    ("/insights/period-glance", MAY, 16),
    ("/insights/fund-flow", MAY, 4),
    ("/insights/income-expense-breakdown", MAY, 4),
    ("/insights/merchants", MAY, 1),
    ("/insights/savings-rate-trend", {}, 2),
    ("/dashboard/savings-rate", {}, 2),
    ("/transactions/overview", {}, 2 * SEEDED_DAYS + 2 * SEEDED_DAYS + 2),
)


async def _seed_daily_ledger(client) -> dict[str, str]:
    """Sign up a user whose two base-currency accounts each hold an expense and an income on each of 30 days"""
    signup_resp = await _create_user(client)
    user_id = UUID(signup_resp.json()["user"]["id"])
    headers = _get_auth_header(signup_resp)
    account_ids = [UUID((await _create_account(client, headers, name=name)).json()["id"]) for name in ("Main Cash", "Savings")]
    groceries = Category(id=uuid4(), owner_id=user_id, name="Groceries", kind=CategoryKind.EXPENSE)
    salary = Category(id=uuid4(), owner_id=user_id, name="Salary", kind=CategoryKind.INCOME)
    market = Merchant(id=uuid4(), owner_id=user_id, name="Market")
    async with TestSession() as session:
        session.add_all([groceries, salary, market])
        for account_id in account_ids:
            for day in range(SEEDED_DAYS):
                for category, amount in ((groceries, -1_000), (salary, 5_000)):
                    session.add(
                        Transaction(
                            created_by_user_id=user_id,
                            account_id=account_id,
                            dt=FIRST_DAY + timedelta(days=day),
                            category_id=category.id,
                            merchant_id=market.id,
                            amount=amount,
                            currency="CAD",
                        )
                    )
        await session.commit()
    return headers


@pytest.mark.parametrize(("path", "params", "limit"), ROUTE_CONVERSION_LIMITS)
async def test_base_currency_totals_convert_once_a_category_not_once_a_day(client, freeze_now, monkeypatch, path, params, limit):
    """A report over 30 days of two base-currency accounts has the database sum their totals across days and accounts."""
    freeze_profile_clock(freeze_now)
    headers = await _seed_daily_ledger(client)
    base_currency_conversions = []
    convert = FxConverter.convert_minor_units

    async def counted(self, amount, *, base, quote, rate_date, group_id=None):
        if base.upper() == quote.upper():
            base_currency_conversions.append(rate_date)
        return await convert(self, amount, base=base, quote=quote, rate_date=rate_date, group_id=group_id)

    monkeypatch.setattr(FxConverter, "convert_minor_units", counted)

    resp = await client.get(path, params=params, headers=headers)

    assert resp.status_code == 200
    assert len(base_currency_conversions) <= limit, f"{len(base_currency_conversions)} conversions in the base currency"
