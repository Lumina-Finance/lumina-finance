"""Taking the bank's amount on a split transaction

The bank's amount reaches a split transaction only with parts that add up to it, sent in the same
save. These tests catch a decision that writes the bank's amount and leaves the parts adding up to the
old one, so every report by category counts a different total from the balance
"""

import uuid
from dataclasses import dataclass
from datetime import date

import pytest

from app.models.bank_transaction import BankTransactionDisposition, OpenReviewKind
from tests.routes.support.bank_sync_helpers import BANK_DATE, _balances, _commit_review_item, _stored_item
from tests.routes.support.manual_entry_helpers import _Ledger, _ledger
from tests.routes.support.merchant_helpers import _get_system_merchant_id
from tests.routes.support.transaction_helpers import _create_transaction

_SPLIT_AMOUNT = "The parts must add up to the new amount. Please change the parts with it"
_PARTS_DONT_ADD_UP = "The parts must add up to the transaction's amount"


@dataclass(frozen=True)
class _Split:
    """A signed-up user's $4.50 coffee and pastry in Everyday's ledger, split $3.00 and $1.50, and its bank transaction"""

    ledger: _Ledger
    transaction: dict
    record_id: uuid.UUID

    @property
    def headers(self) -> dict:
        return self.ledger.headers

    def parts(self, *amounts: int) -> list[dict]:
        """The saved parts with the amounts given, in order"""
        return [
            {"id": part["id"], "category_id": part["category_id"], "merchant_id": part["merchant_id"], "amount": amount}
            for part, amount in zip(self.transaction["parts"], amounts, strict=True)
        ]


async def _split_from_the_bank(client, *, ledger_date: date = BANK_DATE, **record_values) -> _Split:
    """Sign up with the bank's -4.50 on 3 October saved as a split on the date given, with the bank transaction's values given"""
    ledger = await _ledger(client)
    pastry = await client.post("/categories", json={"name": "Pastry", "kind": "expense"}, headers=ledger.headers)
    merchant_id = await _get_system_merchant_id(client, ledger.headers)
    created = await _create_transaction(
        client,
        ledger.headers,
        ledger.everyday_id,
        ledger.category_id,
        dt=ledger_date.isoformat(),
        amount=-450,
        merchant_id=merchant_id,
        parts=[
            {"category_id": ledger.category_id, "merchant_id": merchant_id, "amount": -300},
            {"category_id": pastry.json()["id"], "merchant_id": merchant_id, "amount": -150},
        ],
    )
    assert created.status_code == 201, created.text
    values = {
        "disposition": BankTransactionDisposition.ACCEPTED,
        "transaction_id": uuid.UUID(created.json()["id"]),
        "aligned_date": BANK_DATE,
        "aligned_amount": -450,
        "observed_amount": -475,
    }
    record_id = await _commit_review_item(ledger.everyday_id, **(values | record_values))
    return _Split(ledger, created.json(), record_id)


async def _part_amounts(client, split: _Split) -> list[int]:
    resp = await client.get(f"/transactions/{split.transaction['id']}", headers=split.headers)
    return [part["amount"] for part in resp.json()["parts"]]


async def test_a_correction_to_a_split_transaction_says_it_is_split(client):
    """The review list marks the coffee's correction as split, so the comparison holds Accept until the parts take the new amount"""
    split = await _split_from_the_bank(client, open_kind=OpenReviewKind.CORRECTION, previous_values={"amount": -450})

    resp = await client.get("/bank-review/items", headers=split.headers)

    assert resp.status_code == 200, resp.text
    assert [(item["kind"], item["is_split"]) for item in resp.json()["items"]] == [("correction", True)]


async def test_accepting_the_banks_amount_waits_for_parts_that_add_up_to_it(client):
    """The bank corrects the coffee to -4.75. Accepting it alone is refused and changes nothing, and with the pastry at -1.75 it saves"""
    split = await _split_from_the_bank(client, open_kind=OpenReviewKind.CORRECTION, previous_values={"amount": -450})
    path = f"/bank-review/items/{split.record_id}/accept-change"

    refused = await client.post(path, headers=split.headers)

    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == _SPLIT_AMOUNT
    assert (await _stored_item(split.record_id)).open_kind == OpenReviewKind.CORRECTION
    assert await _part_amounts(client, split) == [-300, -150]

    accepted = await client.post(path, json={"parts": split.parts(-300, -175)}, headers=split.headers)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["amount"] == -475
    assert await _part_amounts(client, split) == [-300, -175]
    assert (await _stored_item(split.record_id)).open_kind is None
    assert await _balances(split.ledger.everyday_id) == [(BANK_DATE, -475)]


@pytest.mark.parametrize("amounts", [(-300, -150), (-300, -200)])
async def test_restoring_the_banks_amount_is_refused_until_the_parts_add_up_to_it(client, amounts):
    """The user saved -4.50 where the bank sent -4.75, and restoring with parts that don't add up to -4.75 changes nothing"""
    split = await _split_from_the_bank(client, aligned_amount=-475)
    path = f"/bank-sync/transaction-sources/{split.transaction['id']}/restore"

    refused = await client.post(path, json={"field": "amount", "parts": split.parts(*amounts)}, headers=split.headers)

    assert (refused.status_code, refused.json()["detail"]) == (422, _PARTS_DONT_ADD_UP)
    assert await _part_amounts(client, split) == [-300, -150]
    assert await _balances(split.ledger.everyday_id) == [(BANK_DATE, -450)]


async def test_restoring_the_banks_amount_with_parts_that_add_up_saves_both(client):
    """Restoring -4.75 with the pastry at -1.75 writes the amount and the parts together, and the amount no longer counts as edited"""
    split = await _split_from_the_bank(client, aligned_amount=-475)
    path = f"/bank-sync/transaction-sources/{split.transaction['id']}/restore"

    restored = await client.post(path, json={"field": "amount", "parts": split.parts(-300, -175)}, headers=split.headers)

    assert restored.status_code == 200, restored.text
    assert restored.json()["amount"] == -475
    assert restored.json()["bank_source"]["edited_fields"] == []
    assert await _part_amounts(client, split) == [-300, -175]


async def test_restoring_the_date_moves_the_parts_with_it(client):
    """The user moved the coffee to 2 October, and restoring the bank's 3 October takes the parts there too, with no parts sent"""
    split = await _split_from_the_bank(client, ledger_date=date(2026, 10, 2), observed_amount=-450)
    path = f"/bank-sync/transaction-sources/{split.transaction['id']}/restore"

    restored = await client.post(path, json={"field": "date"}, headers=split.headers)

    assert restored.status_code == 200, restored.text
    resp = await client.get(f"/transactions/{split.transaction['id']}", headers=split.headers)
    assert [part["dt"] for part in resp.json()["parts"]] == [BANK_DATE.isoformat()] * 2


async def test_accepting_a_date_correction_moves_the_parts_and_needs_no_parts(client):
    """The bank moves the coffee from 2 to 3 October without changing its amount, and accepting takes both parts there with none sent"""
    split = await _split_from_the_bank(
        client,
        ledger_date=date(2026, 10, 2),
        aligned_date=date(2026, 10, 2),
        observed_amount=-450,
        open_kind=OpenReviewKind.CORRECTION,
        previous_values={"date": "2026-10-02"},
    )

    accepted = await client.post(f"/bank-review/items/{split.record_id}/accept-change", headers=split.headers)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["dt"] == BANK_DATE.isoformat()
    assert [part["dt"] for part in accepted.json()["parts"]] == [BANK_DATE.isoformat()] * 2
    assert await _part_amounts(client, split) == [-300, -150]
    assert (await _stored_item(split.record_id)).open_kind is None
    assert await _balances(split.ledger.everyday_id) == [(BANK_DATE, -450)]


async def test_accepting_an_amount_the_parts_already_add_up_to_needs_no_parts(client):
    """The user already set the coffee to -4.50 where the bank corrects -4.00 to it, so accepting saves with no parts sent"""
    split = await _split_from_the_bank(
        client,
        observed_amount=-450,
        aligned_amount=-400,
        open_kind=OpenReviewKind.CORRECTION,
        previous_values={"amount": -400},
    )

    accepted = await client.post(f"/bank-review/items/{split.record_id}/accept-change", headers=split.headers)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["amount"] == -450
    assert await _part_amounts(client, split) == [-300, -150]
    assert (await _stored_item(split.record_id)).open_kind is None
    assert await _balances(split.ledger.everyday_id) == [(BANK_DATE, -450)]


async def test_restoring_the_banks_amount_without_parts_is_refused_and_changes_nothing(client):
    """The user saved -4.50 where the bank sent -4.75, and restoring with no parts says the parts must change with it"""
    split = await _split_from_the_bank(client, aligned_amount=-475)
    path = f"/bank-sync/transaction-sources/{split.transaction['id']}/restore"

    refused = await client.post(path, json={"field": "amount"}, headers=split.headers)

    assert (refused.status_code, refused.json()["detail"]) == (422, _SPLIT_AMOUNT)
    assert await _part_amounts(client, split) == [-300, -150]
    resp = await client.get(f"/transactions/{split.transaction['id']}", headers=split.headers)
    assert (resp.json()["amount"], resp.json()["bank_source"]["edited_fields"]) == (-450, ["amount"])
    assert await _balances(split.ledger.everyday_id) == [(BANK_DATE, -450)]
