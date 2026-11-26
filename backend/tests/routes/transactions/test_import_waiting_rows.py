"""A file imported by someone who applies their rules themselves waits for review instead of reaching the ledger

These tests catch a transaction written for such a file, a waiting row that holds more than the file gave it
or loses what it gave, a choice made after the run opened changing how the file saves, a category left for
review taken from anyone else, and undoing the import leaving rows or what it created behind
"""

import uuid

from sqlalchemy import func, select, text

from app.models.account import Account
from app.models.bank_transaction import BankTransaction, ReviewItemSource
from app.models.merchant import Merchant
from app.models.tag import Tag
from app.models.transaction import Transaction
from app.services.importers.generic import service as generic_service
from tests.conftest import TestSession
from tests.routes.support import _create_account
from tests.routes.support.bank_sync_helpers import BANK_DESCRIPTION, _build_bank_transaction
from tests.routes.transactions._helpers import _setup_user_with_deps
from tests.routes.transactions._import_helpers import _commit_run, _import_run, _open_run, _stage_batch

_BANK = "bank:021000021:000111222333"
_ROWS = [("A1", "2026-03-01", "-10.00", "Corner Roastery", "morning"), ("A2", "2026-03-02", "-20.00", "Hardware Co", None)]


def _payload(account_id, category, rows):
    """Build an import into one account from (bank ID, date, amount, merchant, notes) rows, each filed under the category mapping"""
    return {
        "accounts": [{"source": "Statement", "account_id": account_id}],
        "categories": [category],
        "rows": [
            {
                "account_source": "Statement",
                "category_source": "Spending",
                "dt": dt,
                "amount": amount,
                "merchant_name": merchant,
                "notes": notes,
                "tag_names": ["Trip"],
                "bank_account": _BANK,
                "bank_transaction": bank_id,
            }
            for bank_id, dt, amount, merchant, notes in rows
        ],
    }


async def _choose(client, headers, mode):
    """Save the user's choice of when import rules apply"""
    resp = await client.patch("/me", json={"import_rules_mode": mode}, headers=headers)
    assert resp.status_code == 200, resp.text


async def _waiting_rows():
    """Return every stored bank transaction, earliest date first"""
    async with TestSession() as session:
        return list((await session.execute(select(BankTransaction).order_by(BankTransaction.observed_date))).scalars())


async def _ledger_count():
    """Return how many transactions the ledger holds"""
    async with TestSession() as session:
        return await session.scalar(select(func.count()).select_from(Transaction))


async def test_a_file_saved_on_manual_waits_with_only_the_values_it_gave_and_writes_no_transaction(client):
    """Each row waits as a file row holding the file's own values by id, and the ledger and balance don't move"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")

    resp = await _import_run(client, headers, _payload(account_id, {"source": "Spending", "category_id": category_id}, _ROWS), source="ofx")

    assert resp.status_code == 200, resp.text
    summary = resp.json()
    assert (summary["transactions_created"], summary["transactions_waiting"]) == (0, 2)
    assert await _ledger_count() == 0
    first, second = await _waiting_rows()
    assert (first.source, first.disposition, first.provider, first.external_transaction_hash) == (
        ReviewItemSource.FILE,
        "awaiting_review",
        None,
        None,
    )
    assert (first.description, first.merchant, first.note, first.observed_amount, str(first.observed_date)) == (
        "Corner Roastery",
        "Corner Roastery",
        "morning",
        -1000,
        "2026-03-01",
    )
    assert first.import_run_id is not None
    assert first.bank_transaction_hash is not None
    assert first.rule_fill is None
    assert first.file_values["kind"] == "statement"
    assert first.file_values["category_id"] == category_id
    assert len(first.file_values["tag_ids"]) == 1
    assert "merchant_id" in first.file_values
    assert (second.note, second.description) == (None, "Hardware Co")
    accounts = (await client.get("/accounts", headers=headers)).json()
    assert next(account for account in accounts if account["id"] == account_id)["current_balance"] == 0


async def test_the_choice_when_the_run_opened_decides_how_it_saves(client):
    """Changing the choice while a file is staged changes nothing for that file"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    run_id = await _open_run(client, headers, 2, "generic")
    await _choose(client, headers, "automatic")
    batch = {**_payload(account_id, {"source": "Spending", "category_id": category_id}, _ROWS), "start_row_index": 0}
    staged = await _stage_batch(client, headers, run_id, batch)
    assert staged.status_code == 204, staged.text

    saved = await _commit_run(client, headers, run_id)

    assert saved.status_code == 200, saved.text
    assert (saved.json()["transactions_created"], saved.json()["transactions_waiting"]) == (0, 2)
    assert (await _waiting_rows())[0].file_values["kind"] == "csv"


async def test_a_file_saved_on_automatic_writes_its_rows_as_it_always_did(client):
    """The default choice writes transactions and holds nothing for review"""
    headers, account_id, category_id = await _setup_user_with_deps(client)

    resp = await _import_run(client, headers, _payload(account_id, {"source": "Spending", "category_id": category_id}, _ROWS), source="ofx")

    assert resp.status_code == 200, resp.text
    assert (resp.json()["transactions_created"], resp.json()["transactions_waiting"]) == (2, 0)
    assert await _waiting_rows() == []


async def test_a_category_left_for_review_is_kept_without_one_and_refused_on_automatic(client):
    """Only a run opened on manual takes the answer, and its rows wait with no category"""
    headers, account_id, _ = await _setup_user_with_deps(client)
    leave = {"source": "Spending", "leave_for_review": True}

    refused = await _import_run(client, headers, _payload(account_id, leave, _ROWS), source="ofx")
    assert refused.status_code == 422, refused.text
    assert "left for review" in refused.json()["detail"]

    await _choose(client, headers, "manual")
    resp = await _import_run(client, headers, _payload(account_id, leave, _ROWS), source="ofx")

    assert resp.status_code == 200, resp.text
    assert all("category_id" not in row.file_values for row in await _waiting_rows())


async def test_a_mapping_naming_a_category_and_leaving_it_for_review_is_refused(client):
    """Exactly one action decides a category source"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    both = {"source": "Spending", "category_id": category_id, "leave_for_review": True}

    resp = await _import_run(client, headers, _payload(account_id, both, _ROWS), source="ofx")

    assert resp.status_code == 422, resp.text
    assert "exactly one category action" in resp.json()["detail"]


async def test_a_statement_saved_again_while_its_rows_wait_leaves_them_out(client):
    """A bank ID waiting in the account is not held twice, and a file of only repeats is refused"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS[:1]), source="ofx")).status_code == 200

    overlap = await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")

    assert overlap.status_code == 200, overlap.text
    assert (overlap.json()["transactions_waiting"], overlap.json()["transactions_already_imported"]) == (1, 1)
    again = await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")
    assert again.status_code == 422, again.text
    assert len(await _waiting_rows()) == 2


async def test_a_row_for_a_group_account_is_refused_on_manual_and_writes_nothing(client):
    """Only a user's own accounts hold rows for review, so a group's account is refused naming it"""
    headers, _, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    group = await client.post("/groups", json={"name": "Smith Family"}, headers=headers)
    assert group.status_code == 201, group.text
    joint = await _create_account(client, headers, name="Joint Checking", group_id=group.json()["id"])

    resp = await _import_run(
        client, headers, _payload(joint.json()["id"], {"source": "Spending", "category_id": category_id}, _ROWS), source="ofx"
    )

    assert resp.status_code == 422, resp.text
    assert "Joint Checking" in resp.json()["detail"]
    assert await _waiting_rows() == []


async def test_a_waiting_row_that_appears_after_the_leave_out_read_answers_409_and_writes_nothing(client, monkeypatch):
    """The index refuses the second hold of one bank transaction, and the merchants and tags the file introduced go with it"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS[:1]), source="ofx")).status_code == 200
    late = _payload(account_id, category, _ROWS[:1])
    late["rows"][0].update(merchant_name="Late Merchant", tag_names=["Late Tag"])

    # The read that leaves out waiting rows answered before the first import's row existed
    async def nothing_waits(db, keys):
        return set()

    monkeypatch.setattr(generic_service, "find_waiting_file_rows", nothing_waits)
    resp = await _import_run(client, headers, late, source="ofx")

    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"] == generic_service.BANK_TRANSACTION_RACE_DETAIL
    assert len(await _waiting_rows()) == 1
    async with TestSession() as session:
        merchants = set((await session.execute(select(Merchant.name))).scalars())
        tags = set((await session.execute(select(Tag.name))).scalars())
    assert "Late Merchant" not in merchants
    assert "Late Tag" not in tags


async def test_the_last_import_counts_its_waiting_rows_and_undoing_it_deletes_them_and_what_it_created(client):
    """Undo takes the waiting rows and the merchants the file introduced, and leaves the ledger as it was"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    resp = await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")
    assert resp.status_code == 200, resp.text
    last = (await client.get("/transactions/import/last", headers=headers)).json()
    assert (last["transaction_count"], last["waiting_count"], last["merchant_count"]) == (0, 2, 2)

    undone = await client.post(f"/transactions/import/runs/{last['id']}/undo", headers=headers)

    assert undone.status_code == 200, undone.text
    assert await _waiting_rows() == []
    async with TestSession() as session:
        names = set((await session.execute(select(Merchant.name))).scalars())
    assert not {"Corner Roastery", "Hardware Co"} & names


async def test_undoing_one_run_leaves_the_rows_of_another_run_and_a_banks_item_waiting(client):
    """Undo deletes only the rows stamped with its own run"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    earlier = await _import_run(client, headers, _payload(account_id, category, _ROWS[:1]), source="ofx", file_name="earlier.ofx")
    assert earlier.status_code == 200, earlier.text
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(account_id))
        session.add(_build_bank_transaction(account, "BANK-1"))
        await session.commit()
    later = await _import_run(client, headers, _payload(account_id, category, _ROWS[1:]), source="ofx", file_name="later.ofx")
    assert later.status_code == 200, later.text
    last = (await client.get("/transactions/import/last", headers=headers)).json()
    assert last["file_name"] == "later.ofx"

    undone = await client.post(f"/transactions/import/runs/{last['id']}/undo", headers=headers)

    assert undone.status_code == 200, undone.text
    remaining = await _waiting_rows()
    assert sorted((row.source, row.description) for row in remaining) == [
        (ReviewItemSource.BANK, BANK_DESCRIPTION),
        (ReviewItemSource.FILE, "Corner Roastery"),
    ]


async def test_a_run_with_some_rows_added_and_some_waiting_counts_both(client):
    """Adding one of two waiting rows stamps its ledger row with the run, so the run reads one transaction and one waiting"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")).status_code == 200
    first, _ = await _waiting_rows()
    added = await client.post(
        f"/bank-review/items/{first.id}/add",
        json={"dt": "2026-03-01", "amount": -1000, "merchant_id": first.file_values["merchant_id"], "category_id": category_id},
        headers=headers,
    )
    assert added.status_code == 201, added.text

    # An add moves the data time and ends the undo offer, so the read is made as if nothing had moved it since
    async with TestSession() as session:
        await session.execute(
            text(
                "UPDATE user_cache_states SET changed_at = (SELECT committed_at FROM import_runs LIMIT 1)"
                " WHERE user_id = (SELECT id FROM users)"
            )
        )
        await session.commit()
    last = (await client.get("/transactions/import/last", headers=headers)).json()

    assert (last["transaction_count"], last["waiting_count"]) == (1, 1)


async def test_undoing_a_run_after_one_of_its_rows_was_added_is_refused_and_removes_nothing(client):
    """Adding a row moves the data time, so the run is no longer undoable: the ledger row and the waiting row both stay"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")).status_code == 200
    first, _ = await _waiting_rows()
    added = await client.post(
        f"/bank-review/items/{first.id}/add",
        json={"dt": "2026-03-01", "amount": -1000, "merchant_id": first.file_values["merchant_id"], "category_id": category_id},
        headers=headers,
    )
    assert added.status_code == 201, added.text
    async with TestSession() as session:
        run_id = await session.scalar(text("SELECT id FROM import_runs"))

    undone = await client.post(f"/transactions/import/runs/{run_id}/undo", headers=headers)

    assert undone.status_code == 409, undone.text
    assert await _ledger_count() == 1
    assert len(await _waiting_rows()) == 1


async def test_dismissing_one_of_a_runs_waiting_rows_ends_its_undo(client):
    """A dismissed row is a decision on the import that an undo can't bring back, so the import is no longer offered or undoable"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")).status_code == 200
    run_id = (await client.get("/transactions/import/last", headers=headers)).json()["id"]
    first, _ = await _waiting_rows()

    dismissed = await client.post(f"/bank-review/items/{first.id}/dismiss", headers=headers)

    assert dismissed.status_code == 204, dismissed.text
    assert (await client.get("/transactions/import/last", headers=headers)).json() is None
    undone = await client.post(f"/transactions/import/runs/{run_id}/undo", headers=headers)
    assert undone.status_code == 409, undone.text
    assert [row.description for row in await _waiting_rows()] == ["Hardware Co"]


async def test_dismissing_a_runs_rows_together_ends_its_undo(client):
    """The bulk dismissal ends the undo as a single one does"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")).status_code == 200
    run_id = (await client.get("/transactions/import/last", headers=headers)).json()["id"]
    items = [{"id": str(row.id), "version": row.version} for row in await _waiting_rows()]

    dismissed = await client.post("/bank-review/items/bulk-dismiss", json={"items": items}, headers=headers)

    assert dismissed.status_code == 200, dismissed.text
    assert (await client.get("/transactions/import/last", headers=headers)).json() is None
    assert (await client.post(f"/transactions/import/runs/{run_id}/undo", headers=headers)).status_code == 409


async def test_dismissing_a_banks_item_leaves_an_import_undoable(client):
    """A bank item's dismissal decides nothing about the import, so the import can still be undone"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _choose(client, headers, "manual")
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(account_id))
        session.add(_build_bank_transaction(account, "BANK-1"))
        await session.commit()
    category = {"source": "Spending", "category_id": category_id}
    assert (await _import_run(client, headers, _payload(account_id, category, _ROWS), source="ofx")).status_code == 200
    bank_item = next(row for row in await _waiting_rows() if row.source == ReviewItemSource.BANK)

    dismissed = await client.post(f"/bank-review/items/{bank_item.id}/dismiss", headers=headers)

    assert dismissed.status_code == 204, dismissed.text
    last = (await client.get("/transactions/import/last", headers=headers)).json()
    assert last is not None
    assert (await client.post(f"/transactions/import/runs/{last['id']}/undo", headers=headers)).status_code == 200
