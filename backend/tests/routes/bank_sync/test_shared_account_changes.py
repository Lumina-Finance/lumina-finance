"""The owner's bank changes reach the people an account is shared with

Only the owner links a bank and decides what it sends, but each decision that changes the ledger also
changes what everyone else who can open the account sees. Their app loads the account again only once
their group's change marker moves
"""

import uuid
from datetime import UTC, datetime

import pytest

from app.models.bank_transaction import BankTransactionDisposition, OpenReviewKind
from tests.routes.support.balance_match_helpers import _linked_everyday
from tests.routes.support.bank_sync_helpers import BANK_DATE, _commit_review_item
from tests.routes.support.group_helpers import share_with_partner, shared_changed_at
from tests.routes.support.review_rule_helpers import _commit_filled_item, _rules_inbox, _RulesInbox, _saved
from tests.routes.support.transaction_helpers import _create_transaction

_NEW_ITEM_DECISIONS = ["add", "bulk-add", "bulk-approve", "approve-all"]
_LEDGER_DECISIONS = ["accept-change", "remove-from-ledger", "restore"]


async def _new_item_request(inbox: _RulesInbox, decision: str) -> tuple[str, dict]:
    """Commit a coffee waiting with a merchant and a category, and return the path and body that add it"""
    values = {"merchant_id": inbox.merchant_id, "category_id": inbox.category_id}
    item_id = await _commit_filled_item(inbox, _saved({"id": str(uuid.uuid4()), "name": "Coffee"}, **values))
    if decision == "add":
        return f"/bank-review/items/{item_id}/add", {"dt": BANK_DATE.isoformat(), "amount": -1250, **values}
    if decision == "approve-all":
        return "/bank-review/items/approve-all", {"account_ids": None}
    chosen = {"items": [{"id": str(item_id), "version": 1}]}
    return f"/bank-review/items/{decision}", chosen | (values if decision == "bulk-add" else {})


async def _ledger_item_request(client, inbox: _RulesInbox, decision: str) -> tuple[str, dict | None]:
    """Commit a -40.00 coffee the bank now reads as -42.10 or has removed, and return the path and body that decide it"""
    created = await _create_transaction(client, inbox.headers, inbox.everyday_id, inbox.category_id, dt=BANK_DATE.isoformat(), amount=-4000)
    assert created.status_code == 201, created.text
    open_values = {
        "accept-change": {"open_kind": OpenReviewKind.CORRECTION, "previous_values": {"amount": -4000}},
        "remove-from-ledger": {"open_kind": OpenReviewKind.REMOVAL, "removed_at": datetime(2026, 10, 4, 9, tzinfo=UTC)},
        "restore": {},
    }
    item_id = await _commit_review_item(
        inbox.everyday_id,
        disposition=BankTransactionDisposition.ACCEPTED,
        transaction_id=uuid.UUID(created.json()["id"]),
        observed_amount=-4210,
        aligned_date=BANK_DATE,
        aligned_amount=-4210,
        **open_values[decision],
    )
    if decision == "restore":
        return f"/bank-sync/transaction-sources/{created.json()['id']}/restore", {"field": "amount"}
    return f"/bank-review/items/{item_id}/{decision}", None


@pytest.mark.parametrize("decision", [*_NEW_ITEM_DECISIONS, *_LEDGER_DECISIONS])
async def test_a_review_decision_that_changes_a_shared_account_refreshes_it_for_the_partner(client, decision):
    """The owner's partner can read Everyday, and each decision that changes its ledger moves the marker their app checks"""
    inbox = await _rules_inbox(client)
    partner_headers = await share_with_partner(client, inbox.headers, inbox.everyday_id)
    if decision in _NEW_ITEM_DECISIONS:
        path, body = await _new_item_request(inbox, decision)
    else:
        path, body = await _ledger_item_request(client, inbox, decision)
    before = await shared_changed_at(client, partner_headers)

    decided = await client.post(path, json=body, headers=inbox.headers)

    assert decided.is_success, decided.text
    assert await shared_changed_at(client, partner_headers) != before


async def test_matching_a_shared_accounts_balance_refreshes_it_for_the_partner(client):
    """Recording the 250.00 that brings Everyday to its bank's balance moves the marker the partner's app checks"""
    everyday = await _linked_everyday(client, ("2026-09-15", 100000))
    partner_headers = await share_with_partner(client, everyday.headers, everyday.account_id)
    before = await shared_changed_at(client, partner_headers)

    matched = await client.post(
        f"/accounts/{everyday.account_id}/bank-link/balance-match", json={"offered_amount": 25000}, headers=everyday.headers
    )

    assert matched.status_code == 200, matched.text
    assert await shared_changed_at(client, partner_headers) != before
