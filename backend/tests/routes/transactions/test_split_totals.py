"""A split transaction's parts count everywhere exactly as separate transactions would

These tests catch a total by category, merchant or kind that still reads the split transaction, which
counts its amount twice or under the first part's category alone. Each report is read once with the
amounts recorded as separate transactions and once with them recorded as parts, and must not change
"""

from datetime import UTC, date, datetime, timedelta

from app.utils import date_window
from tests.routes.support.clock_helpers import freeze_profile_clock
from tests.routes.transactions._helpers import _create_category, _create_merchant, _create_transaction, _setup_user_with_deps

# Midday on 15 June in Toronto, where the test user lives, so the user's today and the furthest-ahead calendar's agree
_NOW = datetime(2026, 6, 15, 16, 0, tzinfo=UTC)
_TODAY = date(2026, 6, 15)


def _without_ids(value):
    """A response with every transaction's own identifier left out, which differs between the two recordings"""
    if isinstance(value, dict):
        return {key: _without_ids(item) for key, item in value.items() if key not in {"id", "transaction_id"}}
    if isinstance(value, list):
        return [_without_ids(item) for item in value]
    return value


async def _reports(client, headers, account_id, from_date: date, to_date: date) -> dict[str, object]:
    """Every report that totals transactions by category, merchant or kind, keyed by its address"""
    period = {"from_date": from_date.isoformat(), "to_date": to_date.isoformat()}
    month_to_date = {"range": "MTD"}
    requests = {
        "/transactions/overview": period,
        "/insights/period-glance": period,
        "/insights/fund-flow": period,
        "/insights/income-expense-breakdown": period,
        "/insights/cash-flow": period,
        "/insights/merchant-distribution": period,
        "/insights/merchant-ranking": period,
        "/insights/merchants": period,
        "/insights/savings-rate-trend": {},
        "/dashboard/spending-breakdown": month_to_date,
        "/dashboard/spending-comparison": month_to_date,
        "/dashboard/savings-rate": {},
        f"/accounts/{account_id}/spending-breakdown": month_to_date,
        f"/accounts/{account_id}/cash-flow": {},
        f"/accounts/{account_id}/snapshots": {"from_date": from_date.isoformat()},
        "/me/runway": {},
        "/merchants": {},
    }
    reports = {}
    for address, params in requests.items():
        response = await client.get(address, params=params, headers=headers)
        assert response.status_code == 200, f"{address}: {response.text}"
        reports[address] = _without_ids(response.json())
    return reports


async def test_parts_count_in_every_report_as_separate_transactions_would(client, freeze_now):
    """$80 of groceries at Costco and $40 of household at Ikea total the same as one $120 split into them

    The amounts fall today, which the month-to-date dashboard reads, and last month, which runway reads.
    An income split into salary and a bonus covers the savings rate
    """
    freeze_profile_clock(freeze_now, _NOW)
    freeze_now(date_window, _NOW)
    headers, account_id, groceries_id = await _setup_user_with_deps(client)
    household_id = (await _create_category(client, headers, name="Household")).json()["id"]
    salary_id = (await _create_category(client, headers, name="Pay cheque", kind="income")).json()["id"]
    bonus_id = (await _create_category(client, headers, name="Year-end bonus", kind="income")).json()["id"]
    costco_id = (await _create_merchant(client, headers, name="Costco")).json()["id"]
    ikea_id = (await _create_merchant(client, headers, name="Ikea")).json()["id"]
    employer_id = (await _create_merchant(client, headers, name="Employer")).json()["id"]

    today = _TODAY
    last_month = today.replace(day=1) - timedelta(days=10)
    splits = [(day, [(groceries_id, costco_id, -8000), (household_id, ikea_id, -4000)]) for day in (today, last_month)] + [
        (last_month, [(salary_id, employer_id, 300000), (bonus_id, employer_id, 50000)])
    ]

    separate_ids = []
    for day, parts in splits:
        for category_id, merchant_id, amount in parts:
            response = await _create_transaction(
                client, headers, account_id, category_id, dt=day.isoformat(), amount=amount, merchant_id=merchant_id
            )
            assert response.status_code == 201, response.text
            separate_ids.append(response.json()["id"])
    separate = await _reports(client, headers, account_id, last_month.replace(day=1), today)

    for transaction_id in separate_ids:
        assert (await client.delete(f"/transactions/{transaction_id}", headers=headers)).status_code == 204
    for day, parts in splits:
        category_id, merchant_id, _ = parts[0]
        response = await _create_transaction(
            client,
            headers,
            account_id,
            category_id,
            dt=day.isoformat(),
            amount=sum(amount for _, _, amount in parts),
            merchant_id=merchant_id,
            parts=[{"category_id": category, "merchant_id": merchant, "amount": amount} for category, merchant, amount in parts],
        )
        assert response.status_code == 201, response.text
        assert response.json()["is_split"] is True
    split = await _reports(client, headers, account_id, last_month.replace(day=1), today)

    assert [address for address in separate if split[address] != separate[address]] == []
