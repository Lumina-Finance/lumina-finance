"""Deleting several transactions at once when some came from a bank

Each bank-imported one follows its own account, as deleting it alone does: dismissed while the
account is linked, and taking its bank transaction with it otherwise
"""

from tests.routes.support.bank_sync_helpers import _is_dismissed, _record_bank_source, _still_stored
from tests.routes.support.manual_entry_helpers import COFFEE_DAY, _added_id, _commit_link, _dates_in, _ledger


async def test_a_bulk_delete_dismisses_only_the_bank_imported_transactions_whose_account_is_linked(client):
    """Everyday is linked and Savings isn't, each with a bank-imported 12 July Coffee, and Savings has a manual one too

    All three leave the ledger. Everyday's stays dismissed, and nothing is left of Savings'
    """
    ledger = await _ledger(client)
    manual_id = await _added_id(client, ledger, ledger.savings_id, COFFEE_DAY)
    unlinked_id = await _added_id(client, ledger, ledger.savings_id, COFFEE_DAY)
    linked_id = await _added_id(client, ledger, ledger.everyday_id, COFFEE_DAY)
    await _commit_link(ledger, ledger.everyday_id)
    unlinked_record_id = await _record_bank_source(unlinked_id)
    linked_record_id = await _record_bank_source(linked_id)

    selected = {"transaction_ids": [manual_id, unlinked_id, linked_id]}
    deleted = await client.post("/transactions/bulk/delete", json=selected, headers=ledger.headers)

    assert deleted.status_code == 200, deleted.text
    assert await _dates_in(ledger.savings_id) == []
    assert await _dates_in(ledger.everyday_id) == []
    assert await _is_dismissed(linked_record_id)
    assert not await _still_stored(unlinked_record_id)
