"""A save works through a file's rows a few at a time, so other people's requests are answered in between

The save runs on the event loop that answers every request. A walk over the whole file without a pause
would stop the app from answering anyone until it ended, for seconds on a file of 100,000 rows
"""

import asyncio
from collections import Counter
from contextlib import suppress

import pytest
from sqlalchemy import func, select

from app.models.bank_transaction import BankTransaction
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.schemas.import_run import JournalTransactionRow, TransactionImportRow
from app.services.import_rules import file_rows
from app.services.importers.generic import row_resolution as generic_resolution
from app.services.importers.generic import rule_fill
from app.services.importers.generic import service as generic_service
from app.services.importers.journal import row_resolution as journal_resolution
from app.services.importers.shared.row_turns import ROWS_PER_TURN
from tests.conftest import TestSession
from tests.routes.support import _create_rule_ok, _create_user, _get_auth_header, _make_category, _make_tag
from tests.routes.transactions._import_helpers import (
    _commit_run,
    _csv_batch,
    _firefly_batch,
    _open_run,
    _open_staged_run,
    _stage_batch,
)

# Enough rows for several turns and a shorter last one
_ROWS = ROWS_PER_TURN * 3 + 1


class _RowsBetweenTurns:
    """Counts the rows each step of a save works through, in all and at most between two turns of the event loop"""

    def __init__(self) -> None:
        self.total: Counter[str] = Counter()
        self.most: Counter[str] = Counter()
        self._now: Counter[str] = Counter()

    def counted(self, step, work):
        """Return the function doing one row's work, counting each call under the step's name"""

        def count_and_work(*args, **kwargs):
            self.total[step] += 1
            self._now[step] += 1
            self.most[step] = max(self.most[step], self._now[step])
            return work(*args, **kwargs)

        return count_and_work

    async def wait_like_another_request(self) -> None:
        """Start the counts between turns again each time the loop lets another request run"""
        while True:
            self._now.clear()
            await asyncio.sleep(0)


async def _count_stored(model, *conditions) -> int:
    """Return how many rows a table holds, or how many of them meet the conditions"""
    async with TestSession() as session:
        return await session.scalar(select(func.count()).select_from(model).where(*conditions))


async def _save_counting_rows(client, headers, monkeypatch, source, batch, steps) -> _RowsBetweenTurns:
    """Stage and save a file while another request waits its turn, counting the rows of each step named by (step, owner, function)"""
    run_id = await _open_staged_run(client, headers, batch, source)
    rows = _RowsBetweenTurns()
    for step, owner, function in steps:
        monkeypatch.setattr(owner, function, rows.counted(step, getattr(owner, function)))

    other = asyncio.create_task(rows.wait_like_another_request())
    try:
        saved = await _commit_run(client, headers, run_id, source)
    finally:
        other.cancel()
        with suppress(asyncio.CancelledError):
            await other
    assert saved.status_code == 200, saved.text
    return rows


def _csv_batch_with_bank_ids() -> dict:
    """Build a CSV batch longer than a turn whose rows each carry their own bank ID"""
    batch = _csv_batch(["-1.00"] * _ROWS)
    for index, row in enumerate(batch["rows"]):
        row |= {"merchant_name": "Market", "bank_account": "bank:021000021:000111222333", "bank_transaction": str(index)}
    return batch


@pytest.mark.parametrize("rules_mode", ["automatic", "manual"])
async def test_a_csv_save_lets_others_run_after_each_turn_of_rows_and_stores_them_all(client, monkeypatch, rules_mode):
    """Reading, resolving, looking for bank IDs and applying rules each stop for others, whether the rows reach the ledger or wait for review"""
    headers = _get_auth_header(await _create_user(client))
    chosen = await client.patch("/me", json={"import_rules_mode": rules_mode, "import_rules_either_direction": False}, headers=headers)
    assert chosen.status_code == 200, chosen.text
    side_work = await _make_category(client, headers, "Side work", kind="income")
    await _create_rule_ok(client, headers, tag_ids=[await _make_tag(client, headers)], category_id=side_work)

    rows = await _save_counting_rows(
        client,
        headers,
        monkeypatch,
        "generic",
        _csv_batch_with_bank_ids(),
        [
            ("read", TransactionImportRow, "model_validate"),
            ("resolved", generic_resolution, "get_import_row_account"),
            ("looked for by bank ID", generic_service, "_get_bank_transaction_key"),
            ("matched to rules", rule_fill, "FileRow"),
            ("held to their direction", file_rows, "category_misfit"),
        ],
    )

    # A row's bank ID is read once to find a repeat and once to leave out a row the account holds
    expected = {"read": _ROWS, "resolved": _ROWS, "looked for by bank ID": _ROWS * 2}
    if rules_mode == "automatic":
        assert rows.total == {**expected, "matched to rules": _ROWS, "held to their direction": _ROWS}
        assert (await _count_stored(Transaction), await _count_stored(TransactionTag)) == (_ROWS, _ROWS), "the rule tags every row"
        assert await _count_stored(Transaction, Transaction.category_id == side_work) == 0, "money out never takes the rule's income category"
    else:
        assert rows.total == expected
        assert await _count_stored(BankTransaction) == _ROWS
    assert max(rows.most.values()) <= ROWS_PER_TURN, rows.most


async def test_a_journal_save_lets_others_run_after_each_turn_of_rows_and_stores_them_all(client, monkeypatch):
    """Reading and resolving a journal's rows each stop for others"""
    headers = _get_auth_header(await _create_user(client))

    rows = await _save_counting_rows(
        client,
        headers,
        monkeypatch,
        "firefly",
        _firefly_batch(_ROWS),
        [("read", JournalTransactionRow, "model_validate"), ("resolved", journal_resolution, "get_import_row_account")],
    )

    assert rows.total == {"read": _ROWS, "resolved": _ROWS}
    assert await _count_stored(Transaction) == _ROWS
    assert max(rows.most.values()) <= ROWS_PER_TURN, rows.most


async def test_rows_staged_out_of_order_are_saved_in_the_order_of_the_file(client):
    """The first spelling in the file names the merchant, though the batch holding it arrived last"""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 2)
    for start_row_index, merchant_name in ((1, "CORNER CAFE"), (0, "Corner Cafe")):
        batch = _csv_batch(["-1.00"], start_row_index)
        batch["rows"][0]["merchant_name"] = merchant_name
        staged = await _stage_batch(client, headers, run_id, batch)
        assert staged.status_code == 204, staged.text

    saved = await _commit_run(client, headers, run_id)

    assert saved.status_code == 200, saved.text
    merchants = (await client.get("/merchants", headers=headers)).json()
    assert [merchant["name"] for merchant in merchants if merchant["name"].lower() == "corner cafe"] == ["Corner Cafe"]
