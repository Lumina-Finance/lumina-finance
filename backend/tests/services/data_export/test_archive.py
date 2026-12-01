"""The archive reaches the browser in parts that join into one archive, and a part that cannot continue the export stops it"""

import csv
import io
import struct
import zipfile
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi import HTTPException

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.bank_transaction import BankTransaction
from app.models.base import AccountKind, AccountType, CategoryKind
from app.models.category import Category
from app.models.transaction import Transaction
from app.services import export_parts
from app.services.csv_export import EXPORT_CHUNK_SIZE
from app.services.data_export import archive
from app.services.data_export.date_range import ExportDateRange
from app.services.data_export.files import DATA_EXPORT_FILES, SYNC_WRITTEN_FILES
from app.services.export_parts import DATA_CHANGED_DETAIL, EXPORT_STOPPED_DETAIL
from app.utils.dates import resolve_timezone
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import install_check
from tests.routes.support.bank_sync_helpers import _commit_review_item
from tests.routes.support.identity_helpers import _act_as, _seed_users

# Small enough that a few hundred short rows take several parts
SMALL_BUDGET = 4096

ALL_TIME = ExportDateRange()

# The day the seeded transactions sit on unless a test names another
SEED_DAY = date(2026, 3, 15)


async def _export_parts(user, *, leaving: bool = False, date_range: ExportDateRange = ALL_TIME) -> list[archive.ExportPart]:
    """Ask for part after part, each on a session of its own as each request has, until the last part"""
    parts = []
    token = None
    while True:
        async with _act_as(user.id) as session:
            parts.append(await archive.export_data_part(session, user, date_range, leaving=leaving, part=token))
        token = parts[-1].next_token
        if token is None:
            return parts


async def _seed_transactions(user, count: int, *, day: date = SEED_DAY) -> None:
    async with TestSession() as session:
        account = Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Everyday", currency="CAD")
        # A category name is unique to its owner, so each seeded day gets its own
        category = Category(owner_id=user.id, name=f"Everything {day.isoformat()}", kind=CategoryKind.EXPENSE)
        session.add_all([account, category])
        await session.flush()
        session.add_all(
            Transaction(
                created_by_user_id=user.id,
                account_id=account.id,
                category_id=category.id,
                dt=day,
                amount=-(index + 1),
                currency="CAD",
            )
            for index in range(count)
        )
        await session.commit()


def _files(parts) -> dict[str, bytes]:
    archive_file = zipfile.ZipFile(io.BytesIO(b"".join(part.body for part in parts)))
    assert archive_file.testzip() is None
    return {name: archive_file.read(name) for name in archive_file.namelist()}


async def test_transactions_file_holds_every_row_across_chunks():
    """One row more than a chunk holds still arrives whole, each with its own number."""
    [user] = await _seed_users("long@example.com")
    count = EXPORT_CHUNK_SIZE + 1
    await _seed_transactions(user, count)

    files = _files(await _export_parts(user))

    rows = list(csv.reader(io.StringIO(files["transactions.csv"].decode("utf-8").removeprefix("﻿"))))[1:]
    assert len(rows) == count
    assert sorted(int(row[0]) for row in rows) == list(range(1, count + 1)), "each row has its own number"
    assert {row[6] for row in rows} == {f"-{cents // 100}.{cents % 100:02d}" for cents in range(1, count + 1)}, "each row has its own amount"


async def test_every_part_of_a_range_keeps_only_the_rows_inside_it(monkeypatch):
    """A range carried across many parts keeps the same rows in every part, so the joined file holds only the range's rows."""
    [user] = await _seed_users("range@example.com")
    await _seed_transactions(user, 300, day=date(2025, 3, 15))
    await _seed_transactions(user, 200, day=date(2026, 3, 15))
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)

    parts = await _export_parts(user, date_range=ExportDateRange(start=date(2026, 1, 1)))

    assert len(parts) > 1, "the budget cut the export into several parts"
    rows = list(csv.reader(io.StringIO(_files(parts)["transactions.csv"].decode("utf-8").removeprefix("﻿"))))[1:]
    assert len(rows) == 200
    assert {row[1] for row in rows} == {"2026-03-15"}


@pytest.mark.parametrize(
    "budget",
    [
        pytest.param(1, id="a-budget-of-one-byte-so-each-part-holds-at-most-one-header-and-one-row"),
        pytest.param(50, id="a-few-rows-to-a-part"),
        pytest.param(SMALL_BUDGET, id="many-rows-to-a-part"),
        pytest.param(None, id="a-file-ends-exactly-on-the-budget"),
    ],
)
async def test_parts_joined_hold_every_file_exactly_as_a_single_part_does(monkeypatch, budget):
    """Cutting the export into many parts, inside files and between them, changes no byte of any file."""
    [user] = await _seed_users("parts@example.com")
    await _seed_transactions(user, 300)
    whole = _files(await _export_parts(user))
    if budget is None:
        # The first file is the profile, so a budget of its size ends the first part exactly where the file ends
        budget = len(whole["profile.csv"])

    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", budget)
    parts = await _export_parts(user)

    assert len(parts) > 1, "the budget cut the export into several parts"
    assert [part.next_token is None for part in parts] == [False] * (len(parts) - 1) + [True], "only the last part has no next token"
    assert [part.index for part in parts] == list(range(len(parts))), "each part carries its place"
    assert _files(parts) == whole


async def test_entries_are_dated_with_the_moment_of_the_export_on_the_users_clock(freeze_now):
    """Each entry carries the export's moment on the user's clock, not the 1980 a ZIP entry defaults to, and stays compressed."""
    [user] = await _seed_users("dated@example.com")

    # Half past nine at night in Toronto is already the next day in UTC, so a clock read in UTC dates the entries wrongly
    freeze_now(export_parts, datetime(2026, 3, 15, 1, 30, tzinfo=UTC))
    parts = await _export_parts(user)

    entries = zipfile.ZipFile(io.BytesIO(b"".join(part.body for part in parts))).infolist()
    assert entries
    assert parts[0].filename == "lumina-finance-export-2026-03-14.zip"
    for entry in entries:
        assert entry.date_time == (2026, 3, 14, 21, 30, 0), f"{entry.filename} is dated at the export's moment in Toronto"
        assert entry.compress_type == zipfile.ZIP_DEFLATED


async def test_the_check_is_asked_once_for_a_full_export_however_many_parts_it_takes(monkeypatch):
    """Only the first part asks, so a refusal can come only before any row is read, and a long export is one export."""
    [user] = await _seed_users("asked@example.com")
    await _seed_transactions(user, 300)
    asked = install_check()
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)

    parts = await _export_parts(user)

    assert len(parts) > 3
    assert [(request.kind, request.adding) for request in asked] == [(AllowanceKind.FULL_EXPORT, 1)]


async def test_the_export_taken_on_leaving_is_never_asked_about():
    """A user leaving can always take their data, so the check hears nothing of it, whatever it would answer."""
    [user] = await _seed_users("leaving@example.com")
    asked = install_check(refused={AllowanceKind.FULL_EXPORT})

    parts = await _export_parts(user, leaving=True)

    assert asked == []
    assert _files(parts)


async def test_data_changing_between_parts_stops_the_export_without_a_file(monkeypatch):
    """A row added after the first part changes what the files hold, so the next part refuses rather than mix two states."""
    [user] = await _seed_users("changing@example.com")
    await _seed_transactions(user, 300)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)
    async with _act_as(user.id) as session:
        first = await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=None)
    assert first.next_token is not None

    async with TestSession() as session:
        session.add(
            Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.SAVINGS, name="Rainy day", currency="CAD")
        )
        await session.commit()

    async with _act_as(user.id) as session:
        with pytest.raises(HTTPException) as stopped:
            await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=first.next_token)
    assert (stopped.value.status_code, stopped.value.detail) == (409, DATA_CHANGED_DETAIL)


async def test_a_bank_sync_correcting_an_item_between_parts_stops_the_export_without_a_file(monkeypatch):
    """A correction rewrites a bank item without changing the ledger or any count, and the next part still refuses."""
    [user] = await _seed_users("corrected@example.com")
    await _seed_transactions(user, 300)
    async with TestSession() as session:
        account = Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Linked", currency="CAD")
        session.add(account)
        await session.commit()
    item_id = await _commit_review_item(account.id, "TRN-corrected")
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)
    async with _act_as(user.id) as session:
        first = await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=None)
    assert first.next_token is not None

    async with TestSession() as session:
        item = await session.get_one(BankTransaction, item_id)
        item.description = "Corrected by the bank"
        await session.commit()

    async with _act_as(user.id) as session:
        with pytest.raises(HTTPException) as stopped:
            await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=first.next_token)
    assert (stopped.value.status_code, stopped.value.detail) == (409, DATA_CHANGED_DETAIL)


async def test_a_token_that_is_not_this_exports_to_continue_gets_410(monkeypatch):
    """A changed token, another user's, one for another kind of export and one past its time are all refused alike."""
    [user, other] = await _seed_users("owner@example.com", "other@example.com")
    await _seed_transactions(user, 300)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)
    async with _act_as(user.id) as session:
        first = await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=None)
    token = first.next_token
    assert token is not None
    body, signature = token.split(".")
    tampered = f"{body}.{signature[:-2]}{'AA' if signature[-2:] != 'AA' else 'BB'}"

    async def ask(as_user, part, *, leaving=False, date_range=ALL_TIME):
        async with _act_as(as_user.id) as session:
            with pytest.raises(HTTPException) as stopped:
                await archive.export_data_part(session, as_user, date_range, leaving=leaving, part=part)
        return stopped.value.status_code, stopped.value.detail

    expected = (410, EXPORT_STOPPED_DETAIL)
    assert await ask(user, tampered) == expected
    assert await ask(user, "not a token") == expected
    assert await ask(other, token) == expected
    assert await ask(user, token, leaving=True) == expected, "an export taken on leaving is another export"
    later = ExportDateRange(start=date(2020, 1, 1))
    assert await ask(user, token, date_range=later) == expected, "an export of other days is another export"


async def test_a_token_expires_ten_minutes_after_its_part_and_two_hours_after_the_export_began(monkeypatch, freeze_now):
    """The token of a part is good for ten minutes, and no chain of parts runs longer than two hours."""
    [user] = await _seed_users("expiry@example.com")
    await _seed_transactions(user, 300)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", SMALL_BUDGET)
    start = datetime(2026, 3, 15, 15, 0, tzinfo=UTC)
    freeze_now(export_parts, start)
    async with _act_as(user.id) as session:
        first = await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=None)
    token = first.next_token

    freeze_now(export_parts, start + timedelta(minutes=9))
    async with _act_as(user.id) as session:
        second = await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=token)
    assert second.next_token is not None

    freeze_now(export_parts, start + timedelta(minutes=11))
    async with _act_as(user.id) as session:
        with pytest.raises(HTTPException) as late:
            await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=token)
    assert (late.value.status_code, late.value.detail) == (410, EXPORT_STOPPED_DETAIL)


async def test_an_export_may_not_run_past_two_hours_even_with_a_fresh_token(freeze_now):
    """Each part's token is fresh, but the chain of parts as a whole stops two hours after it began."""
    [user] = await _seed_users("long-running@example.com")
    start = datetime(2026, 3, 15, 15, 0, tzinfo=UTC)
    freeze_now(export_parts, start)
    state = export_parts.start_state(user.id, export_parts.KIND_DATA, "request", "fingerprint")
    freeze_now(export_parts, start + timedelta(minutes=115))
    token = export_parts.seal_token(state)

    freeze_now(export_parts, start + timedelta(minutes=119, seconds=59))
    opened = export_parts.open_token(token, user_id=user.id, kind=export_parts.KIND_DATA, request_hash="request")
    assert opened == replace(state, part_index=state.part_index + 1), "the token names the part after the one that made it"

    freeze_now(export_parts, start + timedelta(hours=2, seconds=1))
    chained = export_parts.seal_token(state)
    with pytest.raises(HTTPException) as over:
        export_parts.open_token(chained, user_id=user.id, kind=export_parts.KIND_DATA, request_hash="request")
    assert (over.value.status_code, over.value.detail) == (410, EXPORT_STOPPED_DETAIL)


async def test_a_clock_moving_between_parts_leaves_every_entry_dated_with_the_first_parts_moment(monkeypatch, freeze_now):
    """The local header of each entry and the directory all carry the moment the export began, not the moment of the part that wrote them."""
    [user] = await _seed_users("clock@example.com")
    await _seed_transactions(user, 50)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 300)
    began = datetime(2026, 3, 15, 15, 0, tzinfo=UTC)
    freeze_now(export_parts, began)
    async with _act_as(user.id) as session:
        parts = [await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=None)]

    token = parts[0].next_token
    minutes = 0
    while token is not None:
        # Each part is asked a minute after the one before, within its token's life and the export's two hours
        minutes = min(minutes + 1, 100)
        freeze_now(export_parts, began + timedelta(minutes=minutes))
        async with _act_as(user.id) as session:
            parts.append(await archive.export_data_part(session, user, ExportDateRange(), leaving=False, part=token))
        token = parts[-1].next_token

    joined = b"".join(part.body for part in parts)
    assert len(parts) > 2, "the export took several parts, each at a later minute"
    local = []
    for entry in zipfile.ZipFile(io.BytesIO(joined)).infolist():
        # A local header's DOS time and date sit at bytes 10 to 14, after the signature, versions, flags and method
        dos_time, dos_date = struct.unpack_from("<HH", joined, entry.header_offset + 10)
        local.append(((dos_date >> 9) + 1980, (dos_date >> 5) & 15, dos_date & 31, dos_time >> 11, (dos_time >> 5) & 63, (dos_time & 31) * 2))
    first_moment = began.astimezone(resolve_timezone(user.tz)).timetuple()[:6]
    assert {entry.date_time for entry in zipfile.ZipFile(io.BytesIO(joined)).infolist()} == {first_moment}
    assert set(local) == {first_moment}


def test_every_file_a_bank_sync_rewrites_is_a_file_the_export_holds():
    """A name missing from the archive's files would drop out of the checksum without a word, letting a sync mix two states."""
    assert SYNC_WRITTEN_FILES <= {file.name for file in DATA_EXPORT_FILES}
    assert SYNC_WRITTEN_FILES == {"bank_items.csv", "bank_links.csv", "bank_connections.csv"}
