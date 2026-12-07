"""Finding and exporting a split transaction

The list holds a split transaction once, with its parts inside it, and finds it by what its parts carry.
A file of single rows, such as the CSV export, holds the parts in its place, so its amounts add up once.
These tests catch a part listed twice, a filter matching the split transaction's copy of the first part,
and an export counting a split amount twice
"""

import csv
import io
import zipfile

import pytest

from tests.routes.transactions._helpers import (
    _create_category,
    _create_merchant,
    _create_tag,
    _create_transaction,
    _setup_user_with_deps,
)

_BYTE_ORDER_MARK = "\ufeff"


async def _costco_run(client):
    """A $120 Costco run split into $80 of groceries and $40 of household at Ikea, beside a plain $50 expense"""
    headers, account_id, groceries_id = await _setup_user_with_deps(client)
    household_id = (await _create_category(client, headers, name="Household")).json()["id"]
    costco_id = (await _create_merchant(client, headers, name="Costco")).json()["id"]
    ikea_id = (await _create_merchant(client, headers, name="Ikea")).json()["id"]
    tag_id = (await _create_tag(client, headers, name="moving")).json()["id"]
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            merchant_id=costco_id,
            notes="Bank: COSTCO WHOLESALE",
            parts=[
                {"category_id": groceries_id, "merchant_id": costco_id, "amount": -8000},
                {"category_id": household_id, "merchant_id": ikea_id, "amount": -4000, "tag_ids": [tag_id], "notes": "Shelves"},
            ],
        )
    ).json()
    plain = (await _create_transaction(client, headers, account_id, groceries_id, dt="2026-03-14", amount=-5000)).json()
    ids = {"groceries": groceries_id, "household": household_id, "costco": costco_id, "ikea": ikea_id, "moving": tag_id}
    return headers, split, plain, ids


async def _listed(client, headers, **params) -> list[str]:
    resp = await client.get("/transactions", params=params, headers=headers)
    assert resp.status_code == 200, resp.text
    return [row["id"] for row in resp.json()]


async def test_the_list_holds_a_split_transaction_once_with_its_parts_inside(client):
    """The parts aren't rows of the list, and come inside the split transaction in order, with converted amounts"""
    headers, split, plain, _ = await _costco_run(client)

    resp = await client.get("/transactions", headers=headers)

    assert [row["id"] for row in resp.json()] == [split["id"], plain["id"]]
    listed = resp.json()[0]
    assert [(part["amount"], part["account_amount"], part["notes"]) for part in listed["parts"]] == [
        (-8000, -8000, None),
        (-4000, -4000, "Shelves"),
    ]
    assert resp.json()[1]["parts"] == []


@pytest.mark.parametrize(
    ("filters", "finds_split"),
    [
        ({"category_id": ["household"]}, True),
        ({"merchant_id": ["ikea"]}, True),
        ({"tag_id": ["moving"]}, True),
        ({"category_id": ["household"], "merchant_id": ["ikea"]}, True),
        # Costco is the first part's merchant and household the second's, so no one part carries both
        ({"category_id": ["household"], "merchant_id": ["costco"]}, False),
        ({"min_amount": 12000, "max_amount": 12000, "amount_currency": "CAD"}, True),
        ({"min_amount": 4000, "max_amount": 4000, "amount_currency": "CAD"}, True),
        ({"min_amount": 4500, "max_amount": 4500, "amount_currency": "CAD"}, False),
        ({"q": "shelves"}, True),
        ({"q": "ikea"}, True),
        ({"q": "wholesale"}, True),
        ({"q": "nothing like it"}, False),
    ],
)
async def test_filters_find_a_split_transaction_by_one_of_its_parts(client, filters, finds_split):
    """A category, merchant and tag must all be on one part, and an amount or search may match the split transaction too"""
    headers, split, _, ids = await _costco_run(client)
    params = {key: [ids[value] for value in values] if isinstance(values, list) else values for key, values in filters.items()}

    assert (split["id"] in await _listed(client, headers, **params)) is finds_split


async def test_a_filter_ignores_the_split_transactions_copy_of_the_first_part(client):
    """Moving the first part to household leaves no groceries part, so the groceries filter no longer finds it"""
    headers, split, plain, ids = await _costco_run(client)
    parts = [
        {"id": part["id"], "category_id": ids["household"], "merchant_id": part["merchant_id"], "amount": part["amount"]}
        for part in split["parts"]
    ]
    assert (await client.patch(f"/transactions/{split['id']}", json={"parts": parts}, headers=headers)).status_code == 200

    assert await _listed(client, headers, category_id=[ids["groceries"]]) == [plain["id"]]


def _csv(text: str) -> list[list[str]]:
    assert text.startswith(_BYTE_ORDER_MARK)
    return list(csv.reader(io.StringIO(text.removeprefix(_BYTE_ORDER_MARK))))


async def test_the_csv_export_holds_the_parts_in_place_of_the_split_transaction(client):
    """Each part is a row of its own and the split transaction isn't, so the amounts add up once"""
    headers, split, _, ids = await _costco_run(client)

    whole_list = _csv((await client.get("/transactions/export", headers=headers)).text)
    household_only = _csv((await client.get("/transactions/export", params={"category_id": ids["household"]}, headers=headers)).text)
    chosen = _csv((await client.post("/transactions/export", json={"transaction_ids": [split["id"]]}, headers=headers)).text)

    amounts = [(row[2], row[5]) for row in whole_list[1:]]
    assert sorted(amounts) == sorted([("Main Groceries", "-80.00"), ("Household", "-40.00"), ("Main Groceries", "-50.00")])
    assert [(row[2], row[5]) for row in household_only[1:]] == [("Household", "-40.00")]
    assert sorted((row[2], row[5]) for row in chosen[1:]) == sorted([("Main Groceries", "-80.00"), ("Household", "-40.00")])


async def test_the_data_export_names_the_transaction_each_part_was_split_from(client):
    """The backup keeps the split transaction and its parts, each part naming its split transaction's number"""
    headers, _, _, _ = await _costco_run(client)

    resp = await client.get("/me/export", headers=headers)

    archive = zipfile.ZipFile(io.BytesIO(resp.content))
    rows = _csv(archive.read("transactions.csv").decode("utf-8"))
    assert rows[0][-1] == "Split from transaction number"
    numbers = {row[6]: row[0] for row in rows[1:]}
    split_from = {row[6]: row[-1] for row in rows[1:]}
    assert split_from == {"-80.00": numbers["-120.00"], "-40.00": numbers["-120.00"], "-120.00": "", "-50.00": ""}


async def test_a_refund_is_offered_the_parts_and_not_the_split_transaction(client):
    """Linking takes a part, so the picker lists the parts in the split transaction's place"""
    headers, split, plain, ids = await _costco_run(client)
    account_id = split["account_id"]
    refund = (await _create_transaction(client, headers, account_id, ids["household"], amount=4000)).json()

    resp = await client.get(f"/transactions/{refund['id']}/refund-link-candidates", headers=headers)

    assert resp.status_code == 200, resp.text
    assert sorted(row["id"] for row in resp.json()) == sorted([*(part["id"] for part in split["parts"]), plain["id"]])
