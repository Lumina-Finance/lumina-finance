"""Rows of an imported file waiting for review are reviewed like the bank's items

They list with the file's own values and no rule behind them, Approve all and the single and bulk add
write them to the ledger with the file's note, import and bank ID, and every way of deciding one deletes
it. The rules fill in over what the file gave, a bank sync's pause never counts them, and a day the
account's bank supplies can't be added. These tests catch a row listed as a bank item, one added with
less than the file gave, a row left behind or a bank ID written twice
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.models.account import Account
from app.models.bank_transaction import BankTransaction
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.schemas.limits import MAX_TRANSACTION_NOTES_LENGTH
from app.services.bank_sync.saved_fills import read_saved_items
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import (
    BANK_DATE,
    LINK_START,
    _build_ledger_transaction,
    _build_waiting_file_row,
    _commit_bank_connection,
    _commit_link,
    _review_page,
    _still_stored,
)
from tests.routes.support.import_rule_helpers import _make_category, _make_merchant, _make_tag
from tests.routes.support.manual_entry_helpers import LATER, TODAY
from tests.routes.support.review_rule_helpers import _coffee_rule, _rules_inbox, _RulesInbox

_HASH = "a" * 64


async def _commit_file_row(inbox: _RulesInbox, *, with_values: bool = True, account_id: str | None = None, **overrides) -> uuid.UUID:
    """Commit a waiting file row in Everyday unless given another account

    It holds the Harbour Coffee merchant and the Coffee category the file gave unless told not to

    A row given file_values replaces them whole
    """
    file_values: dict = {"kind": "csv"}
    if with_values:
        file_values |= {"merchant_id": inbox.merchant_id, "category_id": inbox.category_id}
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(account_id or inbox.everyday_id))
        row = _build_waiting_file_row(account, **{"file_values": file_values, **overrides})
        session.add(row)
        await session.commit()
    return row.id


async def _add(client, inbox: _RulesInbox, item_id: uuid.UUID, **values):
    """Add one item with the inbox's merchant and category on the bank's date at -12.50"""
    payload = {"dt": BANK_DATE.isoformat(), "amount": -1250, "merchant_id": inbox.merchant_id, "category_id": inbox.category_id, **values}
    return await client.post(f"/bank-review/items/{item_id}/add", json=payload, headers=inbox.headers)


async def _ledger() -> list[Transaction]:
    """Return every ledger transaction, earliest date first"""
    async with TestSession() as session:
        return list((await session.execute(select(Transaction).order_by(Transaction.dt))).scalars())


async def test_a_file_row_lists_with_what_the_file_gave_and_no_rule_behind_it(client):
    """The item says CSV import, has no provider, and its merchant and category read as the file's own"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, note="morning", bank_transaction_hash=_HASH)

    page = await _review_page(client, inbox.headers)

    assert page["counts"]["new"] == 1
    [item] = page["items"]
    assert (item["id"], item["kind"], item["source"], item["provider"], item["provider_name"]) == (
        str(item_id),
        "new",
        "file",
        None,
        "CSV import",
    )
    assert item["bank"]["note"] == "morning"
    assert item["rule_fill"]["merchant"] == {"id": inbox.merchant_id, "name": "Harbour Coffee", "rule": None, "auto_matched": False}
    assert item["rule_fill"]["category"]["rule"] is None
    assert page["rules"]["any_addable"] is True


async def test_a_file_row_with_no_category_is_listed_but_cannot_be_added_by_approve_all(client):
    """A row the file gave no category stays waiting after the press, and the page says nothing is addable"""
    inbox = await _rules_inbox(client)
    await _commit_file_row(inbox, with_values=False)

    page = await _review_page(client, inbox.headers)
    with client.expecting_no_change():
        pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert page["rules"]["any_addable"] is False
    assert pressed.json() == {"added_ids": [], "account_ids": [], "more_to_add": False}
    assert (await _review_page(client, inbox.headers))["counts"]["new"] == 1


async def test_approve_all_adds_a_file_row_with_its_note_import_and_bank_id_and_deletes_the_row(client):
    """The ledger row carries what the file gave, and nothing of the waiting row is left"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, note="morning", bank_transaction_hash=_HASH)

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    assert pressed.json()["added_ids"] == [str(item_id)]
    [txn] = await _ledger()
    assert (str(txn.merchant_id), str(txn.category_id), txn.notes, txn.amount, txn.bank_transaction_hash) == (
        inbox.merchant_id,
        inbox.category_id,
        "morning",
        -1250,
        _HASH,
    )
    assert not await _still_stored(item_id)


async def test_approve_all_adds_a_file_row_waiting_with_a_note_over_the_limit_with_the_start_of_it(client):
    """A row staged before notes were capped is added with its first characters rather than failing the press"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, note="n" * (MAX_TRANSACTION_NOTES_LENGTH + 100))

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    assert pressed.json()["added_ids"] == [str(item_id)]
    assert [txn.notes for txn in await _ledger()] == ["n" * MAX_TRANSACTION_NOTES_LENGTH]


async def test_a_bulk_add_adds_a_file_row_waiting_with_a_note_over_the_limit_with_the_start_of_it(client):
    """The same holds when the add sends no note of its own"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, note="n" * (MAX_TRANSACTION_NOTES_LENGTH + 100))
    version = (await _review_page(client, inbox.headers))["items"][0]["version"]

    added = await client.post(
        "/bank-review/items/bulk-add",
        json={"items": [{"id": str(item_id), "version": version}], "merchant_id": inbox.merchant_id, "category_id": inbox.category_id},
        headers=inbox.headers,
    )

    assert added.status_code == 200, added.text
    assert [txn.notes for txn in await _ledger()] == ["n" * MAX_TRANSACTION_NOTES_LENGTH]


async def test_adding_one_file_row_writes_the_ledger_row_once_and_a_repeat_finds_nothing(client):
    """The first add answers with the transaction, the row is gone, and the second request is a not found"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, bank_transaction_hash=_HASH)

    first = await _add(client, inbox, item_id, notes="by hand")
    second = await _add(client, inbox, item_id)

    assert first.status_code == 201, first.text
    assert second.status_code == 404, second.text
    [txn] = await _ledger()
    assert (txn.notes, txn.bank_transaction_hash) == ("by hand", _HASH)
    assert (await _review_page(client, inbox.headers))["items"] == []


async def test_adding_a_file_row_split_into_parts_keeps_its_bank_id_on_the_split_transaction_alone(client):
    """The -12.50 is added as one split transaction holding the file's bank ID and two parts without it, and the row is gone"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, bank_transaction_hash=_HASH)
    part = {"category_id": inbox.category_id, "merchant_id": inbox.merchant_id}

    added = await _add(client, inbox, item_id, parts=[{**part, "amount": -1000}, {**part, "amount": -250}])

    assert added.status_code == 201, added.text
    written = [(txn.is_split, txn.amount, txn.bank_transaction_hash) for txn in await _ledger()]
    assert sorted(written, key=lambda row: row[1]) == [(True, -1250, _HASH), (False, -1000, None), (False, -250, None)]
    assert not await _still_stored(item_id)


async def test_adding_a_file_row_whose_bank_id_the_account_already_holds_is_refused(client):
    """A ledger transaction already carrying the hash makes the add a 409 that says so, and the row keeps waiting"""
    inbox = await _rules_inbox(client)
    first = await _commit_file_row(inbox, bank_transaction_hash=_HASH)
    assert (await _add(client, inbox, first)).status_code == 201
    second = await _commit_file_row(inbox, bank_transaction_hash=_HASH)

    refused = await _add(client, inbox, second)

    assert (refused.status_code, refused.json()["detail"]) == (409, "This transaction is already in your ledger")
    assert await _still_stored(second)
    assert len(await _ledger()) == 1


async def test_dismissing_a_file_row_deletes_it_and_a_bulk_dismissal_does_the_same(client):
    """No dismissed record is kept, since a row from a file has no bank identity to remember"""
    inbox = await _rules_inbox(client)
    single = await _commit_file_row(inbox)
    bulk = await _commit_file_row(inbox)

    dismissed = await client.post(f"/bank-review/items/{single}/dismiss", headers=inbox.headers)
    version = (await _review_page(client, inbox.headers))["items"][0]["version"]
    bulked = await client.post(
        "/bank-review/items/bulk-dismiss", json={"items": [{"id": str(bulk), "version": version}]}, headers=inbox.headers
    )

    assert dismissed.status_code == 204, dismissed.text
    assert bulked.json()["decided_ids"] == [str(bulk)]
    assert not await _still_stored(single)
    assert not await _still_stored(bulk)


@pytest.mark.parametrize(("sent", "written"), [(None, "from the file"), ("by hand", "by hand")])
async def test_a_bulk_add_keeps_a_file_rows_note_unless_the_add_sends_one(client, sent, written):
    """With no note sent the file's stays on the ledger row, and a note sent with the add replaces it"""
    inbox = await _rules_inbox(client)
    item_id = await _commit_file_row(inbox, note="from the file")
    version = (await _review_page(client, inbox.headers))["items"][0]["version"]

    added = await client.post(
        "/bank-review/items/bulk-add",
        json={
            "items": [{"id": str(item_id), "version": version}],
            "merchant_id": inbox.merchant_id,
            "category_id": inbox.category_id,
            **({"notes": sent} if sent else {}),
        },
        headers=inbox.headers,
    )

    assert added.status_code == 200, added.text
    assert [txn.notes for txn in await _ledger()] == [written]


async def test_the_rules_fill_in_over_a_file_row_without_changing_what_the_file_gave(client):
    """Applying rules saves the rule values beside the file's, which the rule's merchant replaces on the list"""
    inbox = await _rules_inbox(client)
    other = await _make_merchant(client, inbox.headers, "Other Cafe")
    item_id = await _commit_file_row(inbox, description="HARBOUR COFFEE 0412")
    async with TestSession() as session:
        row = await session.get_one(BankTransaction, item_id)
        row.file_values = {"kind": "csv", "merchant_id": other}
        await session.commit()
    await _coffee_rule(client, inbox)

    pressed = await client.post("/bank-review/items/apply-rules", headers=inbox.headers)

    assert pressed.json() == {"changed_count": 1}
    [item] = (await _review_page(client, inbox.headers))["items"]
    assert (item["rule_fill"]["merchant"]["name"], item["rule_fill"]["merchant"]["rule"]["name"]) == ("Harbour Coffee", "Coffee")
    assert item["rule_fill"]["category"]["rule"]["name"] == "Coffee"
    stored = await _stored(item_id)
    assert stored.file_values == {"kind": "csv", "merchant_id": other}


async def _stored(item_id: uuid.UUID) -> BankTransaction:
    """Return a waiting item as stored"""
    async with TestSession() as session:
        return await session.get_one(BankTransaction, item_id)


async def test_file_rows_never_count_toward_a_banks_review_pause(client):
    """The backlog of the account counts none, so a large import can't pause a sync"""
    inbox = await _rules_inbox(client)
    for _ in range(3):
        await _commit_file_row(inbox)

    backlogs = await client.get("/bank-review/backlogs", headers=inbox.headers)

    assert backlogs.status_code == 200, backlogs.text
    assert {backlog["account_id"]: backlog["waiting_new_count"] for backlog in backlogs.json()}[inbox.everyday_id] == 0
    assert (await _review_page(client, inbox.headers))["counts"]["new"] == 3


@pytest.mark.parametrize("day", [BANK_DATE, LATER])
async def test_a_file_row_on_a_day_the_banks_link_supplies_is_not_addable_and_the_add_is_refused(client, day):
    """Approve all leaves it waiting, a row dated after today included, and adding it by hand says which bank supplies the day"""
    inbox = await _rules_inbox(client)
    connection = await _commit_bank_connection(inbox.user_id, created_at=datetime(2026, 9, 1, tzinfo=UTC))
    await _commit_link(inbox.everyday_id, connection)
    item_id = await _commit_file_row(inbox, observed_date=day)

    page = await _review_page(client, inbox.headers)
    with client.expecting_no_change():
        pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)
    refused = await _add(client, inbox, item_id, dt=day.isoformat())

    assert page["rules"]["any_addable"] is False
    assert pressed.json()["added_ids"] == []
    assert refused.status_code == 422
    assert "supplies" in refused.json()["detail"]
    assert await _still_stored(item_id)


async def test_the_days_a_bank_supplies_wait_and_the_day_before_is_added(client):
    """Rows on the first day Everyday's bank supplies, today and the next day wait, and the day before is added, as any day in Savings is"""
    inbox = await _rules_inbox(client)
    connection = await _commit_bank_connection(inbox.user_id, created_at=datetime(2026, 8, 1, tzinfo=UTC))
    await _commit_link(inbox.everyday_id, connection)
    waiting = [await _commit_file_row(inbox, observed_date=day) for day in (LINK_START, TODAY, TODAY + timedelta(days=1))]
    before = await _commit_file_row(inbox, observed_date=LINK_START - timedelta(days=1))
    unlinked = await _commit_file_row(inbox, account_id=inbox.savings_id, observed_date=TODAY + timedelta(days=1))

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    assert sorted(pressed.json()["added_ids"]) == sorted(str(item_id) for item_id in (before, unlinked))
    assert all([await _still_stored(item_id) for item_id in waiting])


async def test_reading_file_rows_marks_each_on_or_after_the_import_start_as_supplied(client):
    """The read Approve all repeats under its locks marks rows from the first day Everyday's bank supplies on, a later day included

    The day before stays open, and a row in unlinked Savings is never marked. Approve all reads this again
    after locking, so a link made between its pick and its lock still keeps these rows waiting
    """
    inbox = await _rules_inbox(client)
    connection = await _commit_bank_connection(inbox.user_id, created_at=datetime(2026, 8, 1, tzinfo=UTC))
    await _commit_link(inbox.everyday_id, connection)
    days = [LINK_START - timedelta(days=1), LINK_START, LATER]
    ids = [await _commit_file_row(inbox, observed_date=day) for day in days]
    unlinked = await _commit_file_row(inbox, account_id=inbox.savings_id, observed_date=LATER)

    async with TestSession() as session:
        records = [await session.get_one(BankTransaction, item_id) for item_id in (*ids, unlinked)]
        items = await read_saved_items(session, [(record, False) for record in records])

    assert [item.supplied for item in items] == [False, True, True, False]


async def test_a_file_row_whose_transfer_account_is_gone_is_left_waiting_and_the_press_adds_the_others(client):
    """One row that can't be added doesn't stop Approve all adding the rest"""
    inbox = await _rules_inbox(client)
    transfer = await _make_category(client, inbox.headers, "Move", kind="transfer")
    broken = await _commit_file_row(
        inbox,
        file_values={
            "kind": "csv",
            "merchant_id": inbox.merchant_id,
            "category_id": transfer,
            "counterparty_account_id": str(uuid.uuid4()),
            "counterparty_account_scope": "tracked",
        },
    )
    fine = await _commit_file_row(inbox)

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    assert pressed.json()["added_ids"] == [str(fine)]
    assert await _still_stored(broken)


async def test_a_file_row_whose_bank_id_the_ledger_now_holds_is_left_waiting_and_the_press_adds_the_others(client):
    """A transaction written with the hash after the row waited makes the row unaddable, where the press once answered 409 for the lot"""
    inbox = await _rules_inbox(client)
    clash = await _commit_file_row(inbox, bank_transaction_hash=_HASH)
    fine = await _commit_file_row(inbox)
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(inbox.everyday_id))
        held = _build_ledger_transaction(account, uuid.UUID(inbox.category_id))
        held.bank_transaction_hash = _HASH
        session.add(held)
        await session.commit()

    page = await _review_page(client, inbox.headers)
    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert page["rules"]["any_addable"] is True
    assert pressed.status_code == 200, pressed.text
    assert pressed.json()["added_ids"] == [str(fine)]
    assert await _still_stored(clash)


async def _move_clash(client, inbox: _RulesInbox) -> uuid.UUID:
    """Commit a ledger transaction in Everyday and a file row waiting in Savings under the same bank ID, and return the transaction's id"""
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(inbox.everyday_id))
        moving = _build_ledger_transaction(account, uuid.UUID(inbox.category_id))
        moving.bank_transaction_hash = _HASH
        moving.merchant_id = uuid.UUID(inbox.merchant_id)
        session.add(moving)
        await session.commit()
    await _commit_file_row(inbox, account_id=inbox.savings_id, bank_transaction_hash=_HASH)
    return moving.id


async def test_moving_a_transaction_into_an_account_where_a_file_row_waits_under_its_bank_id_is_refused(client):
    """The row would be added into a second copy, so the move says the account has it"""
    inbox = await _rules_inbox(client)
    moving_id = await _move_clash(client, inbox)

    refused = await client.patch(f"/transactions/{moving_id}", json={"account_id": inbox.savings_id}, headers=inbox.headers)

    assert (refused.status_code, refused.json()["detail"]) == (409, "Savings already has this transaction from an earlier import")


async def test_moving_transactions_in_bulk_into_an_account_where_a_file_row_waits_under_their_bank_id_is_refused(client):
    """The bulk move answers as the single one does"""
    inbox = await _rules_inbox(client)
    moving_id = await _move_clash(client, inbox)

    refused = await client.patch(
        "/transactions/bulk", json={"transaction_ids": [str(moving_id)], "account_id": inbox.savings_id}, headers=inbox.headers
    )

    assert (refused.status_code, refused.json()["detail"]) == (409, "Savings already has 1 of these transactions from an earlier import")


async def test_a_file_transfer_row_is_added_with_the_account_the_file_named(client):
    """The transfer row's own category is kept, so the other account it names is carried to the ledger"""
    inbox = await _rules_inbox(client)
    transfer = await _make_category(client, inbox.headers, "Move", kind="transfer")
    await _commit_file_row(
        inbox,
        file_values={
            "kind": "csv",
            "merchant_id": inbox.merchant_id,
            "category_id": transfer,
            "counterparty_account_id": inbox.savings_id,
            "counterparty_account_scope": "tracked",
        },
    )

    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    [txn] = await _ledger()
    assert (str(txn.category_id), str(txn.counterparty_account_id), txn.counterparty_account_scope) == (transfer, inbox.savings_id, "tracked")


async def test_applying_rules_to_a_file_transfer_row_leaves_it_as_the_file_gave_it(client):
    """Rules never fill a transfer, so the press changes nothing and the other account is still carried to the ledger"""
    inbox = await _rules_inbox(client)
    transfer = await _make_category(client, inbox.headers, "Move", kind="transfer")
    await _commit_file_row(
        inbox,
        description="HARBOUR COFFEE 0412",
        file_values={
            "kind": "csv",
            "merchant_id": inbox.merchant_id,
            "category_id": transfer,
            "counterparty_account_id": inbox.savings_id,
            "counterparty_account_scope": "tracked",
        },
    )
    await _coffee_rule(client, inbox)

    applied = await client.post("/bank-review/items/apply-rules", headers=inbox.headers)
    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert applied.json() == {"changed_count": 0}
    assert pressed.status_code == 200, pressed.text
    [txn] = await _ledger()
    assert (str(txn.category_id), str(txn.counterparty_account_id), txn.counterparty_account_scope) == (transfer, inbox.savings_id, "tracked")


async def test_applying_rules_to_a_file_row_with_tags_keeps_the_files_tags_and_adds_the_rules_once_each(client):
    """The file's two tags and a rule's two tags share one, so the ledger row has three"""
    inbox = await _rules_inbox(client)
    shared, from_file, from_rule = [await _make_tag(client, inbox.headers, name) for name in ("Shared", "File", "Rule")]
    await _commit_file_row(
        inbox,
        description="HARBOUR COFFEE 0412",
        file_values={
            "kind": "csv",
            "merchant_id": inbox.merchant_id,
            "category_id": inbox.category_id,
            "tag_ids": [shared, from_file],
        },
    )
    await _coffee_rule(client, inbox, tag_ids=[shared, from_rule])

    assert (await client.post("/bank-review/items/apply-rules", headers=inbox.headers)).json() == {"changed_count": 1}
    pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert pressed.status_code == 200, pressed.text
    [txn] = await _ledger()
    async with TestSession() as session:
        tags = list(await session.scalars(select(TransactionTag.tag_id).where(TransactionTag.transaction_id == txn.id)))
    assert sorted(str(tag) for tag in tags) == sorted([shared, from_file, from_rule])


async def test_nothing_is_offered_when_only_unusable_file_rows_hold_a_merchant_and_a_category(client):
    """A row whose bank ID the ledger holds counts for nothing, so the button isn't offered and the press adds nothing"""
    inbox = await _rules_inbox(client)
    clash = await _commit_file_row(inbox, bank_transaction_hash=_HASH)
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(inbox.everyday_id))
        held = _build_ledger_transaction(account, uuid.UUID(inbox.category_id))
        held.bank_transaction_hash = _HASH
        session.add(held)
        await session.commit()

    page = await _review_page(client, inbox.headers)
    with client.expecting_no_change():
        pressed = await client.post("/bank-review/items/approve-all", json={"account_ids": None}, headers=inbox.headers)

    assert page["rules"]["any_addable"] is False
    assert pressed.json() == {"added_ids": [], "account_ids": [], "more_to_add": False}
    assert await _still_stored(clash)
