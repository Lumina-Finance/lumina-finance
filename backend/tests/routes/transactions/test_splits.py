"""Splitting a transaction into parts that count in its place

A split transaction keeps its account, date and amount, so balances don't move, and its parts carry
the categories, merchants and tags. A save that breaks a rule of the split changes nothing
"""

import pytest

from app.allowance_hook import AllowanceKind
from tests.routes.support.allowance_helpers import install_check
from tests.routes.transactions._helpers import (
    _create_category,
    _create_merchant,
    _create_tag,
    _create_transaction,
    _get,
    _get_system_category_id,
    _link,
    _refund,
    _setup_user_with_deps,
)

_DATE = "2026-03-15"


async def _split_setup(client):
    """A user with an account, two expense categories and a merchant"""
    headers, account_id, groceries_id = await _setup_user_with_deps(client)
    household_id = (await _create_category(client, headers, name="Household")).json()["id"]
    merchant_id = (await _create_merchant(client, headers, name="Costco")).json()["id"]
    return headers, account_id, groceries_id, household_id, merchant_id


def _part(category_id, merchant_id, amount, **overrides):
    return {"category_id": category_id, "merchant_id": merchant_id, "amount": amount, **overrides}


async def _balance(client, headers, account_id):
    resp = await client.get(f"/accounts/{account_id}/snapshots", params={"from_date": "2026-03-01"}, headers=headers)
    return resp.json()[-1]["balance"] if resp.json() else 0


async def test_split_on_create_keeps_the_balance_and_returns_the_parts(client):
    """A $120 expense split into $80 and $40 moves the balance by $120 once, and lists both parts in order"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    tag_id = (await _create_tag(client, headers, name="weekly")).json()["id"]

    resp = await _create_transaction(
        client,
        headers,
        account_id,
        groceries_id,
        amount=-12000,
        merchant_id=merchant_id,
        parts=[
            _part(groceries_id, merchant_id, -8000, tag_ids=[tag_id], notes="food"),
            _part(household_id, merchant_id, -4000),
        ],
    )

    assert resp.status_code == 201
    body = resp.json()
    assert body["is_split"] is True
    assert [(part["category_id"], part["amount"], part["split_position"]) for part in body["parts"]] == [
        (groceries_id, -8000, 0),
        (household_id, -4000, 1),
    ]
    assert body["parts"][0]["tag_ids"] == [tag_id]
    assert body["parts"][0]["notes"] == "food"
    assert all(part["split_parent_id"] == body["id"] and part["dt"] == _DATE for part in body["parts"])
    assert await _balance(client, headers, account_id) == -12000


async def test_splitting_an_existing_transaction_mirrors_the_first_part(client):
    """The split transaction takes the first part's category, merchant and tags"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    tag_id = (await _create_tag(client, headers, name="weekly")).json()["id"]
    txn = (await _create_transaction(client, headers, account_id, groceries_id, amount=-12000)).json()

    resp = await client.patch(
        f"/transactions/{txn['id']}",
        json={"parts": [_part(household_id, merchant_id, -2000, tag_ids=[tag_id]), _part(groceries_id, merchant_id, -10000)]},
        headers=headers,
    )

    assert resp.status_code == 200
    body = resp.json()
    assert (body["category_id"], body["merchant_id"], body["tag_ids"]) == (household_id, merchant_id, [tag_id])
    assert await _balance(client, headers, account_id) == -12000


async def test_twenty_parts_split_and_twenty_one_are_refused(client):
    """A split holds at most twenty parts"""
    headers, account_id, groceries_id, _, merchant_id = await _split_setup(client)

    twenty = await _create_transaction(
        client, headers, account_id, groceries_id, amount=-2000, parts=[_part(groceries_id, merchant_id, -100)] * 20
    )
    twenty_one = await _create_transaction(
        client, headers, account_id, groceries_id, amount=-2100, parts=[_part(groceries_id, merchant_id, -100)] * 21
    )

    assert twenty.status_code == 201
    assert len(twenty.json()["parts"]) == 20
    assert twenty_one.status_code == 422


@pytest.mark.parametrize(
    ("amounts", "detail"),
    [
        ([-12000], "Add at least 2 parts"),
        ([-8000, -3999], "The parts must add up to the transaction's amount"),
        ([-8000, -4001], "The parts must add up to the transaction's amount"),
        ([-12000, 0], "Each part must be more than zero and go the same way as the transaction"),
        ([-13000, 1000], "Each part must be more than zero and go the same way as the transaction"),
    ],
)
async def test_a_refused_split_changes_nothing(client, amounts, detail):
    """Too few parts, parts a cent off either way, a zero part or one going the other way are refused, leaving the transaction as it was"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    txn = (await _create_transaction(client, headers, account_id, groceries_id, amount=-12000)).json()

    resp = await client.patch(
        f"/transactions/{txn['id']}",
        json={"parts": [_part(household_id, merchant_id, amount) for amount in amounts]},
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == detail
    after = await _get(client, headers, txn["id"])
    assert (after["is_split"], after["parts"], after["category_id"]) == (False, [], groceries_id)
    assert await _balance(client, headers, account_id) == -12000


async def test_a_transfer_is_not_split_and_a_part_is_not_a_transfer(client):
    """Transfers can't be split, and no part may take a transfer or balance adjustment category"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    transfer_id = await _get_system_category_id(client, headers, "Transfer")
    adjustment_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    expense = (await _create_transaction(client, headers, account_id, groceries_id, amount=-12000)).json()
    transfer = (await _create_transaction(client, headers, account_id, transfer_id, amount=-12000, counterparty_account_scope="outside")).json()

    split_transfer = await client.patch(
        f"/transactions/{transfer['id']}",
        json={"parts": [_part(groceries_id, merchant_id, -6000), _part(household_id, merchant_id, -6000)]},
        headers=headers,
    )
    adjustment_part = await client.patch(
        f"/transactions/{expense['id']}",
        json={"parts": [_part(groceries_id, merchant_id, -6000), _part(adjustment_id, merchant_id, -6000)]},
        headers=headers,
    )

    assert (split_transfer.status_code, split_transfer.json()["detail"]) == (422, "Transfers can't be split")
    assert (adjustment_part.status_code, adjustment_part.json()["detail"]) == (422, "A part can't be a transfer or a balance adjustment")


async def test_an_expense_with_a_refund_is_not_split(client):
    """A refund links whole transactions or parts, so a linked expense is unlinked before it splits"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    salary_id = await _get_system_category_id(client, headers, "Salary")
    expense = (await _create_transaction(client, headers, account_id, groceries_id, amount=-12000)).json()
    refund = await _refund(client, headers, account_id, salary_id, expense["id"], amount=1000)

    split_expense = await client.patch(
        f"/transactions/{expense['id']}",
        json={"parts": [_part(groceries_id, merchant_id, -6000), _part(household_id, merchant_id, -6000)]},
        headers=headers,
    )
    split_refund = await client.patch(
        f"/transactions/{refund['id']}",
        json={"parts": [_part(salary_id, merchant_id, 500), _part(salary_id, merchant_id, 500)]},
        headers=headers,
    )

    assert (split_expense.status_code, split_expense.json()["detail"]) == (422, "Please unlink this expense's refunds before splitting it")
    assert (split_refund.status_code, split_refund.json()["detail"]) == (422, "Please unlink this refund before splitting it")


async def test_removing_the_split_leaves_the_first_parts_values(client):
    """An empty parts list deletes the parts, and the transaction counts again as the first part was"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(household_id, merchant_id, -8000), _part(groceries_id, merchant_id, -4000)],
        )
    ).json()

    resp = await client.patch(f"/transactions/{split['id']}", json={"parts": []}, headers=headers)

    assert resp.status_code == 200
    body = resp.json()
    assert (body["is_split"], body["parts"], body["category_id"]) == (False, [], household_id)
    assert (await client.get(f"/transactions/{split['parts'][0]['id']}", headers=headers)).status_code == 404
    assert await _balance(client, headers, account_id) == -12000


async def test_a_split_transaction_takes_its_category_from_its_parts(client):
    """Changing a split transaction's category is refused, while sending its own back passes"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
        )
    ).json()

    changed = await client.patch(f"/transactions/{split['id']}", json={"category_id": household_id}, headers=headers)
    unchanged = await client.patch(f"/transactions/{split['id']}", json={"category_id": groceries_id, "notes": "receipt"}, headers=headers)

    assert changed.status_code == 422
    assert unchanged.status_code == 200
    assert unchanged.json()["notes"] == "receipt"


async def test_a_new_amount_or_date_reaches_the_parts(client):
    """A date change moves every part, and an amount change needs parts that add up to it"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
        )
    ).json()
    kept = [{**_part(part["category_id"], merchant_id, part["amount"]), "id": part["id"]} for part in split["parts"]]

    moved = await client.patch(f"/transactions/{split['id']}", json={"dt": "2026-03-10"}, headers=headers)
    amount_alone = await client.patch(f"/transactions/{split['id']}", json={"amount": -12500}, headers=headers)
    kept[0]["amount"] = -8500
    amount_with_parts = await client.patch(f"/transactions/{split['id']}", json={"amount": -12500, "parts": kept}, headers=headers)

    assert moved.status_code == 200
    assert {part["dt"] for part in moved.json()["parts"]} == {"2026-03-10"}
    assert amount_alone.status_code == 422
    assert amount_with_parts.status_code == 200
    assert [part["id"] for part in amount_with_parts.json()["parts"]] == [part["id"] for part in split["parts"]]
    assert await _balance(client, headers, account_id) == -12500


async def test_a_part_changes_only_its_category_merchant_tags_and_note(client):
    """A part's amount follows its split transaction, and editing the first part's category reaches the split transaction"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
        )
    ).json()
    first_id = split["parts"][0]["id"]

    amount = await client.patch(f"/transactions/{first_id}", json={"amount": -9000}, headers=headers)
    category = await client.patch(f"/transactions/{first_id}", json={"category_id": household_id, "notes": "soap"}, headers=headers)

    assert (amount.status_code, amount.json()["detail"]) == (
        422,
        "A part's amount, date and account come from its split transaction. Please change them there",
    )
    assert category.status_code == 200
    assert (await _get(client, headers, split["id"]))["category_id"] == household_id


async def test_deleting_a_split_transaction_deletes_its_tagged_parts(client):
    """A single delete and a bulk delete each take the parts, tags included, and a part alone isn't deleted"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    tag_id = (await _create_tag(client, headers, name="weekly")).json()["id"]

    async def tagged_split():
        return (
            await _create_transaction(
                client,
                headers,
                account_id,
                groceries_id,
                amount=-12000,
                parts=[_part(groceries_id, merchant_id, -8000, tag_ids=[tag_id]), _part(household_id, merchant_id, -4000, tag_ids=[tag_id])],
            )
        ).json()

    single = await tagged_split()
    bulk = await tagged_split()

    part_alone = await client.delete(f"/transactions/{single['parts'][0]['id']}", headers=headers)
    part_in_bulk = await client.post("/transactions/bulk/delete", json={"transaction_ids": [bulk["parts"][0]["id"]]}, headers=headers)
    single_delete = await client.delete(f"/transactions/{single['id']}", headers=headers)
    bulk_delete = await client.post("/transactions/bulk/delete", json={"transaction_ids": [bulk["id"]]}, headers=headers)

    assert part_alone.status_code == part_in_bulk.status_code == 422
    assert single_delete.status_code == 204
    assert bulk_delete.status_code == 200
    for part in single["parts"] + bulk["parts"]:
        assert (await client.get(f"/transactions/{part['id']}", headers=headers)).status_code == 404
    assert await _balance(client, headers, account_id) == 0


async def test_a_split_counts_once_toward_the_allowance(client):
    """The allowance check hears of the transaction a split holds, never of its parts"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    asked = install_check()
    await _create_transaction(
        client,
        headers,
        account_id,
        groceries_id,
        amount=-12000,
        parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
    )

    await _create_transaction(client, headers, account_id, groceries_id, amount=-100)

    held = [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION]
    assert held == [(0, 1), (1, 1)]


async def test_bulk_edit_keeps_a_split_with_its_parts(client):
    """A bulk edit can't redate a part or recategorize a split transaction, and a part's new category reaches its split transaction"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
        )
    ).json()
    first_id = split["parts"][0]["id"]

    redate = await client.patch("/transactions/bulk", json={"transaction_ids": [first_id], "dt": "2026-03-01"}, headers=headers)
    recategorize = await client.patch(
        "/transactions/bulk", json={"transaction_ids": [split["id"]], "category_id": household_id}, headers=headers
    )
    part_category = await client.patch("/transactions/bulk", json={"transaction_ids": [first_id], "category_id": household_id}, headers=headers)

    assert redate.status_code == recategorize.status_code == 422
    assert part_category.status_code == 200
    assert (await _get(client, headers, split["id"]))["category_id"] == household_id


async def test_a_refund_links_to_a_part_and_never_to_the_split_transaction(client):
    """A split transaction acts as a folder, so a refund links to one of its parts"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    salary_id = await _get_system_category_id(client, headers, "Salary")
    split = (
        await _create_transaction(
            client,
            headers,
            account_id,
            groceries_id,
            amount=-12000,
            parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
        )
    ).json()
    money_in = (await _create_transaction(client, headers, account_id, salary_id, amount=1000)).json()

    to_split = await _link(client, headers, money_in["id"], split["id"])
    to_part = await _link(client, headers, money_in["id"], split["parts"][1]["id"])

    assert (to_split.status_code, to_split.json()["detail"]) == (422, "A split transaction can't be linked. Please link one of its parts")
    assert to_part.status_code == 204
