"""What the allowance check refuses when transactions are added: by hand, by an import and by approving a bank item

The check is told how many transactions the user owns alone and how many the write adds. A refusal
answers 403 with the check's own sentence and adds nothing, an import is refused whole, and deleting
transactions frees room at once
"""

import uuid

import pytest

from app.allowance_hook import AllowanceKind
from app.models.bank_transaction import BankTransactionDisposition
from tests.routes.support import _account_names
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, limit_stored_transactions
from tests.routes.support.bank_sync_helpers import BANK_DATE, _commit_review_item, _ledger_rows, _stored_item
from tests.routes.support.group_helpers import create_group, seed_group_account, seed_group_category
from tests.routes.support.manual_entry_helpers import _ledger
from tests.routes.support.review_rule_helpers import _commit_filled_item, _rules_inbox, _saved
from tests.routes.transactions._helpers import _create_transaction, _setup_user_with_deps
from tests.routes.transactions._import_helpers import _csv_batch, _firefly_batch, _import_run, _list_transactions


async def test_adding_by_hand_at_the_ceiling_is_refused_with_the_sentence_and_deleting_frees_room(client):
    """The third transaction is refused when two are allowed, and the same add works once one is deleted"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    asked = limit_stored_transactions(2)
    first = await _create_transaction(client, headers, account_id, category_id)
    second = await _create_transaction(client, headers, account_id, category_id)
    assert (first.status_code, second.status_code) == (201, 201)

    refused = await _create_transaction(client, headers, account_id, category_id)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert len(await _list_transactions(client, headers)) == 2, "a refused add created a transaction"
    assert [(request.kind, request.held, request.adding) for request in asked] == [
        (AllowanceKind.TRANSACTION, 0, 1),
        (AllowanceKind.TRANSACTION, 1, 1),
        (AllowanceKind.TRANSACTION, 2, 1),
    ]

    assert (await client.delete(f"/transactions/{first.json()['id']}", headers=headers)).status_code == 204
    allowed = await _create_transaction(client, headers, account_id, category_id)

    assert allowed.status_code == 201, allowed.text


async def test_a_mistake_in_a_transaction_is_answered_before_the_ceiling(client):
    """An unknown category is the user's mistake, so it is answered as one rather than with the check's sentence"""
    headers, account_id, _ = await _setup_user_with_deps(client)
    limit_stored_transactions(0)

    answered = await _create_transaction(client, headers, account_id, str(uuid.uuid4()))

    assert (answered.status_code, answered.json()["detail"]) == (422, "Category not found")


async def test_the_check_is_told_only_the_transactions_the_user_owns_alone(client):
    """Three transactions in a group's account the user reaches are not counted, so the user holding one of their own is told one"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    group = await create_group(client, headers)
    shared_account = await seed_group_account(client, headers, group, name="Shared")
    shared_category = await seed_group_category(client, headers, group, name="Shared food")
    for _ in range(3):
        assert (await _create_transaction(client, headers, shared_account, shared_category)).status_code == 201
    assert (await _create_transaction(client, headers, account_id, category_id)).status_code == 201
    asked = limit_stored_transactions(2)

    added = await _create_transaction(client, headers, account_id, category_id)

    assert added.status_code == 201, added.text
    assert [(request.held, request.adding) for request in asked] == [(1, 1)]


async def test_adding_to_a_groups_account_is_never_asked_about(client):
    """A transaction the group owns takes no room from the user, so it is added at a ceiling of nothing and the check is not asked"""
    headers, *_ = await _setup_user_with_deps(client)
    group = await create_group(client, headers)
    shared_account = await seed_group_account(client, headers, group, name="Shared")
    shared_category = await seed_group_category(client, headers, group, name="Shared food")
    asked = limit_stored_transactions(0)

    added = await _create_transaction(client, headers, shared_account, shared_category)

    assert added.status_code == 201, added.text
    assert asked == []


@pytest.mark.parametrize(
    ("source", "batch", "rows"),
    [
        pytest.param("generic", _csv_batch(["-1.00", "-2.00", "-3.00"]), 3, id="csv"),
        pytest.param("firefly", _firefly_batch(3), 3, id="firefly"),
    ],
)
async def test_an_import_passing_the_ceiling_is_refused_whole_and_saves_nothing(client, source, batch, rows):
    """Three rows against room for two are refused with the sentence, with no account or transaction saved, and the same file saves with room"""
    headers, *_ = await _setup_user_with_deps(client)
    names_before = await _account_names(client, headers)
    asked = limit_stored_transactions(2)

    refused = await _import_run(client, headers, batch, source)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == names_before, "the account of a refused import was saved"
    assert await _list_transactions(client, headers) == []
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, rows)]

    limit_stored_transactions(rows)
    saved = await _import_run(client, headers, batch, source)

    assert saved.status_code == 200, saved.text
    assert len(await _list_transactions(client, headers)) == rows


@pytest.mark.parametrize("path", ["approve-all", "bulk-approve"])
async def test_approving_at_the_ceiling_is_refused_and_leaves_every_item_waiting(client, path):
    """Two waiting items against room for one answer 403 with the sentence, and neither reaches the ledger"""
    inbox = await _rules_inbox(client)
    rule = {"id": str(uuid.uuid4()), "name": "Coffee"}
    saved = _saved(rule, merchant_id=inbox.merchant_id, category_id=inbox.category_id)
    items = [await _commit_filled_item(inbox, saved, f"TRN-{number}") for number in range(2)]
    asked = limit_stored_transactions(1)
    payload = {"account_ids": None} if path == "approve-all" else {"items": [{"id": str(item), "version": 1} for item in items]}

    pressed = await client.post(f"/bank-review/items/{path}", json=payload, headers=inbox.headers)

    assert pressed.status_code == 403, pressed.text
    assert pressed.json()["detail"] == ALLOWANCE_REASON
    assert await _ledger_rows(inbox.everyday_id) == []
    assert [(await _stored_item(item)).disposition for item in items] == [BankTransactionDisposition.AWAITING_REVIEW] * 2
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]


async def test_approving_all_with_room_asks_once_for_every_item_and_adds_them(client):
    """Two waiting items against room for two are one ask of two, never one ask for each"""
    inbox = await _rules_inbox(client)
    rule = {"id": str(uuid.uuid4()), "name": "Coffee"}
    saved = _saved(rule, merchant_id=inbox.merchant_id, category_id=inbox.category_id)
    for number in range(2):
        await _commit_filled_item(inbox, saved, f"TRN-{number}")
    asked = limit_stored_transactions(2)

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    assert len(await _ledger_rows(inbox.everyday_id)) == 2
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]


async def test_approving_one_item_at_the_ceiling_is_refused_with_the_sentence_and_the_item_waits(client):
    """The one item stays waiting for review, and the user is told why"""
    ledger = await _ledger(client)
    tesco = (await client.post("/merchants", json={"name": "Tesco"}, headers=ledger.headers)).json()["id"]
    item = await _commit_review_item(ledger.everyday_id, "TRN-1001", observed_amount=-2340)
    limit_stored_transactions(0)
    payload = {"dt": BANK_DATE.isoformat(), "amount": -2340, "merchant_id": tesco, "category_id": ledger.category_id}

    refused = await client.post(f"/bank-review/items/{item}/add", json=payload, headers=ledger.headers)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _ledger_rows(ledger.everyday_id) == []
    assert (await _stored_item(item)).disposition == BankTransactionDisposition.AWAITING_REVIEW


async def test_adding_selected_items_with_room_asks_once_for_every_item_and_adds_them(client):
    """Two selected items against room for two are one ask of two, never one ask for each"""
    ledger = await _ledger(client)
    tesco = (await client.post("/merchants", json={"name": "Tesco"}, headers=ledger.headers)).json()["id"]
    items = [await _commit_review_item(ledger.everyday_id, f"TRN-{number}", observed_amount=-450 * (number + 1)) for number in range(2)]
    asked = limit_stored_transactions(2)
    payload = {
        "items": [{"id": str(item), "version": 1} for item in items],
        "merchant_id": tesco,
        "category_id": ledger.category_id,
    }

    added = await client.post("/bank-review/items/bulk-add", json=payload, headers=ledger.headers)

    assert added.status_code == 200, added.text
    assert len(await _ledger_rows(ledger.everyday_id)) == 2
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]


async def test_adding_selected_items_asks_once_and_a_refusal_leaves_every_one_waiting(client):
    """Two selected items against room for one are asked as two, once, and neither reaches the ledger"""
    ledger = await _ledger(client)
    tesco = (await client.post("/merchants", json={"name": "Tesco"}, headers=ledger.headers)).json()["id"]
    items = [await _commit_review_item(ledger.everyday_id, f"TRN-{number}", observed_amount=-450 * (number + 1)) for number in range(2)]
    asked = limit_stored_transactions(1)
    payload = {
        "items": [{"id": str(item), "version": 1} for item in items],
        "merchant_id": tesco,
        "category_id": ledger.category_id,
    }

    refused = await client.post("/bank-review/items/bulk-add", json=payload, headers=ledger.headers)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _ledger_rows(ledger.everyday_id) == []
    assert [(await _stored_item(item)).disposition for item in items] == [BankTransactionDisposition.AWAITING_REVIEW] * 2
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]
