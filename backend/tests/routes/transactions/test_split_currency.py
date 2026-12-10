"""A split on a foreign-currency account keeps its parts in the split transaction's currency and rate

A part has no currency or rate of its own, so each one takes its split transaction's, and the list
converts each part as it would a separate transaction of that amount. These tests catch a part saved
in the user's currency while its split transaction is in another, and a converted amount that differs
from what the same amount recorded on its own shows
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services.fx import FrankfurterProvider
from tests.routes.transactions._helpers import (
    _create_account,
    _create_transaction,
    _get,
    _part,
    _seed_usd_currency,
    _split_setup,
)

_RATE_FIELDS = ("amount", "currency", "fx_rate", "account_amount", "base_currency_amount")


@pytest.fixture(autouse=True)
def _daily_rates(monkeypatch):
    """Answer every USD to CAD rate the list asks for with 1.5, so no test reaches the rate provider"""

    async def get_rates(self, base, quote, start_date, end_date):
        return {date(2026, 3, 15): Decimal("1.5")}

    monkeypatch.setattr(FrankfurterProvider, "get_rates", get_rates)


async def _usd_split(client, currency: str, fx_rate: float | None):
    """A user with a USD account holding a 30.00 expense in the currency given, split into 20.00 and 10.00, and the same two amounts unsplit

    Returns:
        Tuple of (auth_headers, split transaction, the two separate transactions)
    """
    headers, _, groceries_id, household_id, merchant_id = await _split_setup(client)
    await _seed_usd_currency()
    account_id = (await _create_account(client, headers, name="US Chequing", currency="USD")).json()["id"]
    rate = {"currency": currency, "fx_rate": fx_rate}
    created = await _create_transaction(
        client,
        headers,
        account_id,
        groceries_id,
        amount=-3000,
        merchant_id=merchant_id,
        parts=[_part(groceries_id, merchant_id, -2000), _part(household_id, merchant_id, -1000)],
        **rate,
    )
    assert created.status_code == 201, created.text
    separate = [
        (
            await _create_transaction(
                client, headers, account_id, groceries_id, amount=amount, merchant_id=merchant_id, notes="separate", **rate
            )
        ).json()
        for amount in (-2000, -1000)
    ]
    return headers, created.json(), separate


@pytest.mark.parametrize(("currency", "fx_rate"), [("USD", None), ("CAD", 1.25)])
async def test_each_part_keeps_the_currency_and_rate_of_its_split_transaction(client, currency, fx_rate):
    """On a USD account, parts of a split in the account's currency or in another with a rate carry that currency and rate"""
    _, split, _ = await _usd_split(client, currency, fx_rate)

    assert (split["currency"], split["fx_rate"]) == (currency, fx_rate)
    assert [(part["currency"], part["fx_rate"]) for part in split["parts"]] == [(currency, fx_rate)] * 2


@pytest.mark.parametrize(("currency", "fx_rate"), [("USD", None), ("CAD", 1.25)])
async def test_a_part_converts_as_a_separate_transaction_of_its_amount_would(client, currency, fx_rate):
    """The list converts each part into the account's and the user's currency exactly as it does the same amount recorded alone"""
    headers, split, separate = await _usd_split(client, currency, fx_rate)

    listed = (await client.get("/transactions", headers=headers)).json()

    row = next(row for row in listed if row["id"] == split["id"])
    alone = {item["amount"]: item for item in listed if item["notes"] == "separate"}
    assert len(alone) == len(separate) == 2
    for part in row["parts"]:
        assert part["account_amount"] is not None, "the part's amount was converted"
        assert {field: part[field] for field in _RATE_FIELDS} == {field: alone[part["amount"]][field] for field in _RATE_FIELDS}
    assert sum(part["account_amount"] for part in row["parts"]) == row["account_amount"], (
        "the parts add up to the split in the account's currency"
    )
    assert sum(part["base_currency_amount"] for part in row["parts"]) == row["base_currency_amount"], "and in the user's currency"


async def test_a_new_rate_on_the_split_transaction_reaches_its_parts(client):
    """Changing the rate the split was recorded at takes every part to it, and a part keeps the currency"""
    headers, split, _ = await _usd_split(client, "CAD", 1.25)

    resp = await client.patch(f"/transactions/{split['id']}", json={"fx_rate": 1.5}, headers=headers)

    assert resp.status_code == 200, resp.text
    assert [(part["currency"], part["fx_rate"]) for part in (await _get(client, headers, split["id"]))["parts"]] == [("CAD", 1.5)] * 2
