"""A save or a bulk edit that breaks a rule of a split is refused whole

Each refusal answers with its own sentence and leaves the split transaction, its parts, their tags and
their refund links exactly as they were. These tests catch a guard that stops refusing, such as a part
that another transaction's part id replaces, a part with a refund that a save drops, or a part that a
bulk edit moves away from its split transaction
"""

from tests.routes.support.group_helpers import create_group, seed_group_account, seed_group_category
from tests.routes.support.merchant_helpers import _get_system_merchant_id
from tests.routes.transactions._helpers import (
    _BULK_FOLDER,
    _BULK_SHARED,
    _GROUP_SPLIT,
    _LINKED_PART_REMOVAL,
    _PART_FIELDS,
    _PART_SPLIT,
    _PART_TRANSFER,
    _UNKNOWN_PART,
    NONEXISTENT_ID,
    _balance,
    _create_account,
    _create_category,
    _create_merchant,
    _create_tag,
    _create_transaction,
    _get,
    _get_system_category_id,
    _link,
    _part,
    _setup_user_with_deps,
    _split_setup,
)


async def _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id) -> dict:
    """A $120 expense split into $80 of groceries and $40 of household"""
    resp = await _create_transaction(
        client,
        headers,
        account_id,
        groceries_id,
        amount=-12000,
        merchant_id=merchant_id,
        parts=[_part(groceries_id, merchant_id, -8000), _part(household_id, merchant_id, -4000)],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _keeping(split: dict, *amounts: int) -> list[dict]:
    """Entries that keep the split's parts by id, with the amounts given"""
    return [
        {**_part(part["category_id"], part["merchant_id"], amount), "id": part["id"]}
        for part, amount in zip(split["parts"], amounts, strict=True)
    ]


async def test_parts_naming_a_part_of_another_transaction_or_user_are_refused(client):
    """A kept part must be one of this transaction's parts, so a part id from a sibling split, from another user or from nowhere is refused"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    other_headers, other_account, other_category = await _setup_user_with_deps(client, email="other@example.com", name_prefix="Other")
    other_merchant = (await _create_merchant(client, other_headers, name="Other shop")).json()["id"]
    mine = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    sibling = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    theirs = (
        await _create_transaction(
            client,
            other_headers,
            other_account,
            other_category,
            amount=-12000,
            merchant_id=other_merchant,
            parts=[_part(other_category, other_merchant, -8000), _part(other_category, other_merchant, -4000)],
        )
    ).json()
    before = [
        await _get(client, headers, mine["id"]),
        await _get(client, headers, sibling["id"]),
        await _get(client, other_headers, theirs["id"]),
    ]
    foreign = {
        "a part of another transaction": sibling["parts"][0]["id"],
        "a part of another user": theirs["parts"][0]["id"],
        "a part that doesn't exist": NONEXISTENT_ID,
    }

    for what, part_id in foreign.items():
        entries = [{**_part(groceries_id, merchant_id, -8000), "id": part_id}, _part(household_id, merchant_id, -4000)]
        resp = await client.patch(f"/transactions/{mine['id']}", json={"parts": entries}, headers=headers)
        assert (resp.status_code, resp.json()["detail"]) == (422, _UNKNOWN_PART), what

    after = [
        await _get(client, headers, mine["id"]),
        await _get(client, headers, sibling["id"]),
        await _get(client, other_headers, theirs["id"]),
    ]
    assert after == before, "no refused save changed this split, the sibling or the other user's"


async def test_a_part_is_not_split_again(client):
    """Sending parts on a part is refused, whether they would split it or empty it, and the part stays as it was"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    part_id = split["parts"][0]["id"]
    halves = [_part(groceries_id, merchant_id, -4000), _part(household_id, merchant_id, -4000)]

    for what, parts in {"two parts": halves, "no parts": []}.items():
        resp = await client.patch(f"/transactions/{part_id}", json={"parts": parts}, headers=headers)
        assert (resp.status_code, resp.json()["detail"]) == (422, _PART_SPLIT), what

    assert await _get(client, headers, split["id"]) == split
    assert (await _get(client, headers, part_id))["is_split"] is False


async def test_a_transaction_in_a_group_account_is_not_split(client):
    """Splitting a group account's transaction is refused on create and on edit, and the transaction is left whole"""
    headers, _, _ = await _setup_user_with_deps(client)
    group = await create_group(client, headers)
    account_id = await seed_group_account(client, headers, group, name="Shared")
    food_id = await seed_group_category(client, headers, group, name="Shared food")
    fun_id = await seed_group_category(client, headers, group, name="Shared fun")
    merchant_id = await _get_system_merchant_id(client, headers)
    halves = [_part(food_id, merchant_id, -6000), _part(fun_id, merchant_id, -6000)]
    whole = (await _create_transaction(client, headers, account_id, food_id, amount=-12000, notes="whole")).json()

    on_edit = await client.patch(f"/transactions/{whole['id']}", json={"parts": halves}, headers=headers)
    on_create = await _create_transaction(client, headers, account_id, food_id, amount=-12000, notes="new", parts=halves)

    assert (on_edit.status_code, on_edit.json()["detail"]) == (422, _GROUP_SPLIT)
    assert (on_create.status_code, on_create.json()["detail"]) == (422, _GROUP_SPLIT)
    assert await _get(client, headers, whole["id"]) == whole
    listed = await client.get("/transactions", headers=headers)
    assert [row["id"] for row in listed.json()] == [whole["id"]], "the refused create left no transaction behind"


async def test_a_part_with_a_refund_stays_through_any_save_that_would_remove_it(client):
    """Leaving out a part a refund is linked to, or removing the split, is refused and keeps every part, while the unlinked part may go"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    salary_id = await _get_system_category_id(client, headers, "Salary")
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    refund = (await _create_transaction(client, headers, account_id, salary_id, amount=1000)).json()
    linked = split["parts"][1]
    assert (await _link(client, headers, refund["id"], linked["id"])).status_code == 204
    before = await _get(client, headers, split["id"])
    refusals = {
        "parts that leave it out": [_keeping(split, -8000, -4000)[0], _part(household_id, merchant_id, -4000)],
        "no parts": [],
    }

    for what, parts in refusals.items():
        resp = await client.patch(f"/transactions/{split['id']}", json={"parts": parts}, headers=headers)
        assert (resp.status_code, resp.json()["detail"]) == (422, _LINKED_PART_REMOVAL), what

    assert await _get(client, headers, split["id"]) == before, "every part was kept, with its refund"
    assert (await _get(client, headers, refund["id"]))["refund_of_transaction_id"] == linked["id"]

    keeps_linked = [_keeping(split, -8000, -4000)[1], _part(groceries_id, merchant_id, -8000)]
    resp = await client.patch(f"/transactions/{split['id']}", json={"parts": keeps_linked}, headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["parts"][0]["id"] == linked["id"], "the part with the refund is kept and the other replaced"
    assert (await _get(client, headers, refund["id"]))["refund_of_transaction_id"] == linked["id"]


async def test_deleting_a_split_takes_a_parts_refund_link_and_keeps_the_refund(client):
    """The split transaction goes with its parts and the link to one of them, and the refund stays as a transaction of its own"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    salary_id = await _get_system_category_id(client, headers, "Salary")
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    refund = (await _create_transaction(client, headers, account_id, salary_id, amount=1000)).json()
    assert (await _link(client, headers, refund["id"], split["parts"][1]["id"])).status_code == 204

    deleted = await client.delete(f"/transactions/{split['id']}", headers=headers)

    assert deleted.status_code == 204
    for row in (split, *split["parts"]):
        assert (await client.get(f"/transactions/{row['id']}", headers=headers)).status_code == 404
    assert (await _get(client, headers, refund["id"]))["refund_of_transaction_id"] is None
    assert await _balance(client, headers, account_id) == 1000


async def test_a_part_keeps_its_date_and_account_from_its_split_transaction(client):
    """A part's own edit of its date or account is refused, and nothing moves"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    savings_id = (await _create_account(client, headers, name="Savings")).json()["id"]
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    part_id = split["parts"][0]["id"]

    for field, value in {"dt": "2026-03-01", "account_id": savings_id}.items():
        resp = await client.patch(f"/transactions/{part_id}", json={field: value}, headers=headers)
        assert (resp.status_code, resp.json()["detail"]) == (422, _PART_FIELDS), field

    assert await _get(client, headers, split["id"]) == split
    assert await _balance(client, headers, account_id) == -12000
    assert await _balance(client, headers, savings_id) == 0


async def test_bulk_edit_keeps_a_split_and_its_parts_together(client):
    """No bulk edit gives a split or its parts an account, date or direction, or the split a merchant or tags, and one such row fails the set"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    savings_id = (await _create_account(client, headers, name="Savings")).json()["id"]
    tag_id = (await _create_tag(client, headers, name="weekly")).json()["id"]
    other_merchant = (await _create_merchant(client, headers, name="Ikea")).json()["id"]
    transfer_id = await _get_system_category_id(client, headers, "Transfer")
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)
    plain = (await _create_transaction(client, headers, account_id, groceries_id, amount=-5000, notes="plain")).json()
    first, second = split["parts"]
    shared = {
        "a new account": {"account_id": savings_id},
        "a new date": {"dt": "2026-03-01"},
        "a new direction": {"direction": "reverse"},
    }
    folder = {
        "a new merchant": {"merchant_id": other_merchant},
        "added tags": {"add_tag_ids": [tag_id]},
        "replaced tags": {"override_tags": True},
    }
    reaching_split = {"the split transaction": [split["id"]], "the split transaction with a plain one": [split["id"], plain["id"]]}
    reaching_part = {"a part": [first["id"]], "a part with a plain transaction": [second["id"], plain["id"]]}

    for target, ids in {**reaching_split, **reaching_part}.items():
        for what, change in shared.items():
            resp = await client.patch("/transactions/bulk", json={"transaction_ids": ids, **change}, headers=headers)
            assert (resp.status_code, resp.json()["detail"]) == (422, _BULK_SHARED), f"{what} on {target}"
    for target, ids in reaching_split.items():
        for what, change in folder.items():
            resp = await client.patch("/transactions/bulk", json={"transaction_ids": ids, **change}, headers=headers)
            assert (resp.status_code, resp.json()["detail"]) == (422, _BULK_FOLDER), f"{what} on {target}"
    to_transfer = await client.patch("/transactions/bulk", json={"transaction_ids": [first["id"]], "category_id": transfer_id}, headers=headers)
    single_to_transfer = await client.patch(f"/transactions/{first['id']}", json={"category_id": transfer_id}, headers=headers)

    assert (to_transfer.status_code, to_transfer.json()["detail"]) == (422, _PART_TRANSFER)
    assert (single_to_transfer.status_code, single_to_transfer.json()["detail"]) == (422, _PART_TRANSFER)
    assert await _get(client, headers, split["id"]) == split, "no refused edit changed the split or its parts"
    assert await _get(client, headers, plain["id"]) == plain, "a refused set changed none of its plain transactions either"

    allowed = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [second["id"]], "merchant_id": other_merchant, "add_tag_ids": [tag_id]},
        headers=headers,
    )

    assert allowed.status_code == 200, allowed.text
    changed = await _get(client, headers, second["id"])
    assert (changed["merchant_id"], changed["tag_ids"]) == (other_merchant, [tag_id]), "a part takes a merchant and tags in bulk"
    assert (await _get(client, headers, split["id"]))["merchant_id"] == merchant_id, "the split transaction follows only its first part"


async def test_parts_with_another_users_category_merchant_or_tag_are_refused(client):
    """What another user owns isn't found for a part, so the split keeps its parts as they were"""
    headers, account_id, groceries_id, household_id, merchant_id = await _split_setup(client)
    other_headers, _, _ = await _setup_user_with_deps(client, email="other@example.com", name_prefix="Other")
    theirs = {
        "category": ({"category_id": (await _create_category(client, other_headers, name="Theirs")).json()["id"]}, "Category not found"),
        "merchant": ({"merchant_id": (await _create_merchant(client, other_headers, name="Their shop")).json()["id"]}, "Merchant not found"),
        "tag": ({"tag_ids": [(await _create_tag(client, other_headers, name="theirs")).json()["id"]]}, "Tag not found"),
    }
    split = await _costco_run(client, headers, account_id, groceries_id, household_id, merchant_id)

    for what, (change, detail) in theirs.items():
        entries = _keeping(split, -8000, -4000)
        entries[1] = {**entries[1], **change}
        resp = await client.patch(f"/transactions/{split['id']}", json={"parts": entries}, headers=headers)
        assert (resp.status_code, resp.json()["detail"]) == (422, detail), what

    assert await _get(client, headers, split["id"]) == split
