"""The full data export follows a date range for dated rows, and an install's ceiling refuses a range too large to serve"""

import csv
import io
import uuid
import zipfile
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from app.allowance_hook import AllowanceKind
from app.export_ceiling_hook import set_export_ceilings
from app.models.user import User
from app.services import export_parts
from app.services.data_export import date_range
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import install_check
from tests.routes.support.bank_sync_helpers import _DISMISSED, _commit_other_users_account, _commit_review_item
from tests.routes.support.group_helpers import create_group, seed_group_account, seed_group_base_budget, seed_group_category
from tests.routes.support.transaction_helpers import _create_transaction
from tests.routes.transactions._helpers import _setup_user_with_deps

BYTE_ORDER_MARK = "﻿"


def _read_file(response, name: str) -> list[list[str]]:
    """Return one CSV file of the archive as rows, header first"""
    text = zipfile.ZipFile(io.BytesIO(response.content)).read(name).decode("utf-8")
    return list(csv.reader(io.StringIO(text.removeprefix(BYTE_ORDER_MARK))))


async def _seed_years(client, headers, account_id, category_id, years: range, per_year: int = 1) -> None:
    """Give the user `per_year` transactions in each of the years, all on the 15th of June"""
    for year in years:
        for _ in range(per_year):
            resp = await _create_transaction(client, headers, account_id, category_id, dt=f"{year}-06-15")
            assert resp.status_code == 201, resp.text


async def test_range_keeps_dated_rows_inside_it_and_every_other_row_whole(client):
    """Transactions and budget periods follow the range, while accounts, categories and the profile stay whole."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    for day in ("2025-12-31", "2026-01-15", "2026-01-31", "2026-02-01"):
        assert (await _create_transaction(client, headers, account_id, category_id, dt=day)).status_code == 201
    budget = await client.post(
        "/base-budgets",
        json={
            "name": "Monthly",
            "currency": "CAD",
            "recurrence_freq": "monthly",
            "recurrence_dom": 1,
            "recurs": True,
            "category_ids": [category_id],
            "period_start": "2026-01-01",
            "overall_limit": 100_000,
        },
        headers=headers,
    )
    assert budget.status_code in (200, 201), budget.text
    whole = await client.get("/me/export", headers=headers)

    ranged = await client.get("/me/export", params={"from_date": "2026-01-01", "to_date": "2026-01-31"}, headers=headers)

    assert ranged.status_code == 200
    assert [row[1] for row in _read_file(ranged, "transactions.csv")[1:]] == ["2026-01-31", "2026-01-15"], (
        "only January's transactions, newest first"
    )
    assert [row[2] for row in _read_file(ranged, "budget_periods.csv")[1:]] == ["2026-01-01"], "only the period that starts in January"
    for name in ("profile.csv", "accounts.csv", "categories.csv", "merchants.csv", "budgets.csv"):
        assert _read_file(ranged, name) == _read_file(whole, name), f"{name} holds every row whatever the range"


async def test_open_ended_ranges_keep_everything_from_a_start_or_up_to_an_end(client):
    """A range with only a start runs to the latest day, and one with only an end starts at the earliest."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2024, 2027))

    from_start = await client.get("/me/export", params={"from_date": "2025-01-01"}, headers=headers)
    to_end = await client.get("/me/export", params={"to_date": "2025-12-31"}, headers=headers)

    assert [row[1] for row in _read_file(from_start, "transactions.csv")[1:]] == ["2026-06-15", "2025-06-15"]
    assert [row[1] for row in _read_file(to_end, "transactions.csv")[1:]] == ["2025-06-15", "2024-06-15"]


async def test_a_refund_whose_expense_is_outside_the_range_names_no_expense(client):
    """Every file stands on its own, so a refund can't point at a transaction number the file doesn't hold."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    expense = await _create_transaction(client, headers, account_id, category_id, dt="2025-12-31", amount=-1250)
    refund = await _create_transaction(
        client, headers, account_id, category_id, dt="2026-01-15", amount=500, refund_of_transaction_id=expense.json()["id"]
    )
    assert refund.status_code == 201, refund.text

    whole = await client.get("/me/export", headers=headers)
    ranged = await client.get("/me/export", params={"from_date": "2026-01-01"}, headers=headers)

    # The refund's column is found by its heading, so a column added after it moves nothing here
    header, *rows = _read_file(whole, "transactions.csv")
    refund_of = header.index("Refund of transaction number")
    assert [row[0] for row in rows] == ["1", "2"]
    assert rows[0][refund_of] == "2", "the refund names its expense in the whole export"
    assert [(row[0], row[refund_of]) for row in _read_file(ranged, "transactions.csv")[1:]] == [("1", "")], (
        "and names none when the expense is left out"
    )


async def test_a_start_after_the_end_is_refused(client):
    """A reversed range is refused before anything is read."""
    headers, _, _ = await _setup_user_with_deps(client)

    resp = await client.get("/me/export", params={"from_date": "2026-02-01", "to_date": "2026-01-01"}, headers=headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Start date must be before end date"


@pytest.mark.parametrize(
    ("params", "filename"),
    [
        ({"from_date": "2005-01-01", "to_date": "2013-12-31"}, "lumina-finance-export-2005-01-01-to-2013-12-31.zip"),
        ({"from_date": "2014-01-01"}, "lumina-finance-export-from-2014-01-01.zip"),
        ({"to_date": "2013-12-31"}, "lumina-finance-export-until-2013-12-31.zip"),
    ],
    ids=["both", "start only", "end only"],
)
async def test_the_file_name_carries_the_range(client, params, filename):
    """Files of a split export can be told apart by name."""
    headers, _, _ = await _setup_user_with_deps(client)

    resp = await client.get("/me/export", params=params, headers=headers)

    assert resp.status_code == 200
    assert resp.headers["content-disposition"] == f'attachment; filename="{filename}"'


async def test_a_range_over_the_ceiling_is_refused_naming_the_latest_end_that_fits(client):
    """With a ceiling of 8 rows and one a year, 20 years from the start fits only 8, so the message names where the 9th begins."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    set_export_ceilings(full_export_rows=8)

    resp = await client.get("/me/export", headers=headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "This export is too large, so please choose an end date of Jun 14, 2014 or earlier, or a shorter range"
    assert resp.json()["export_too_large"] == {"latest_end": "2014-06-14"}, (
        "the date also comes as data, for a page to write in the user's own format"
    )


async def test_a_range_over_the_ceiling_never_asks_the_allowance_check(client):
    """A range refused for its size is no export, so a check counting exports is asked only about the range that fits."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    set_export_ceilings(full_export_rows=8)
    asked = install_check()

    refused = await client.get("/me/export", headers=headers)
    served = await client.get("/me/export", headers=headers, params={"to_date": "2014-06-14"})

    assert (refused.status_code, served.status_code) == (422, 200)
    assert [request.kind for request in asked] == [AllowanceKind.FULL_EXPORT]


async def test_a_split_export_is_served_in_two_files_that_together_hold_everything(client):
    """The user exports the early years, then the rest, and gets two files covering the whole history."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    set_export_ceilings(full_export_rows=12)

    refused = await client.get("/me/export", headers=headers)
    first = await client.get("/me/export", params={"to_date": "2014-06-14"}, headers=headers)
    second = await client.get("/me/export", params={"from_date": "2014-06-15"}, headers=headers)

    assert refused.status_code == 422
    assert (first.status_code, second.status_code) == (200, 200)
    first_days = [row[1] for row in _read_file(first, "transactions.csv")[1:]]
    second_days = [row[1] for row in _read_file(second, "transactions.csv")[1:]]
    assert len(first_days) + len(second_days) == 20
    assert max(first_days) < min(second_days), "no transaction is in both files"


async def test_a_ranged_export_in_parts_keeps_its_range_in_every_part_and_refuses_a_part_asked_for_another(client, monkeypatch):
    """Each part carries the first part's range, so the joined file holds its rows, and a part asked for another range gets 410."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    ranged = {"from_date": "2010-01-01", "to_date": "2014-12-31"}
    whole = await client.get("/me/export", params=ranged, headers=headers)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 200)
    parts = [await client.get("/me/export", params=ranged, headers=headers)]
    while token := parts[-1].headers.get("export-next-part"):
        parts.append(await client.get("/me/export", params=ranged, headers={**headers, "Export-Part": token}))
    other_range = await client.get(
        "/me/export", params={**ranged, "to_date": "2020-12-31"}, headers={**headers, "Export-Part": parts[0].headers["export-next-part"]}
    )

    assert len(parts) > 2
    assert [part.status_code for part in parts] == [200] * len(parts)
    joined = SimpleNamespace(content=b"".join(part.content for part in parts))
    assert [row[1] for row in _read_file(joined, "transactions.csv")[1:]] == [f"{year}-06-15" for year in range(2014, 2009, -1)]
    assert _read_file(joined, "transactions.csv") == _read_file(whole, "transactions.csv")
    assert other_range.status_code == 410


async def test_a_range_at_the_ceiling_is_served(client):
    """A range holding exactly the ceiling's rows is not over it."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2024, 2027))
    set_export_ceilings(full_export_rows=3)

    resp = await client.get("/me/export", headers=headers)

    assert resp.status_code == 200


async def test_with_no_ceiling_every_range_is_served(client):
    """A server nobody set a ceiling on serves a long history whole, as it always did."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))

    resp = await client.get("/me/export", headers=headers)

    assert resp.status_code == 200
    assert len(_read_file(resp, "transactions.csv")) == 21


async def test_a_ceiling_counts_only_the_rows_the_range_keeps(client):
    """The same history is refused whole and served once the range leaves enough of it out."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    set_export_ceilings(full_export_rows=5)

    refused = await client.get("/me/export", params={"from_date": "2010-01-01"}, headers=headers)
    served = await client.get("/me/export", params={"from_date": "2021-01-01"}, headers=headers)

    assert refused.status_code == 422
    assert served.status_code == 200


async def test_the_end_date_named_is_counted_from_the_chosen_start_and_never_falls_before_it(client):
    """Starting in mid-history, the rows run out of room after the start, so the end named is on or after the start."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2006, 2026))
    set_export_ceilings(full_export_rows=3)

    resp = await client.get("/me/export", params={"from_date": "2012-07-01"}, headers=headers)

    assert resp.status_code == 422
    assert resp.json()["export_too_large"] == {"latest_end": "2016-06-14"}, (
        "rows of 2013, 2014 and 2015 fit from the start, and the row of June 15, 2016 is the fourth"
    )


async def test_a_first_day_over_the_ceiling_by_itself_names_no_end_date(client):
    """When even the start day holds too much, no end date helps, so the message only asks for a shorter range."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    await _seed_years(client, headers, account_id, category_id, range(2025, 2026), per_year=3)
    set_export_ceilings(full_export_rows=2)

    resp = await client.get("/me/export", headers=headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "This export is too large, so please choose a shorter range"
    assert resp.json()["export_too_large"] == {"latest_end": None}


@pytest.mark.parametrize("ceiling", [0, -5])
def test_a_ceiling_below_one_is_refused(ceiling):
    """A ceiling that no export could meet is a mistake in the code setting it."""
    with pytest.raises(ValueError, match="at least 1"):
        set_export_ceilings(full_export_rows=ceiling)
    with pytest.raises(ValueError, match="at least 1"):
        set_export_ceilings(csv_export_rows=ceiling)


async def test_bank_items_follow_the_range_by_observed_date_and_an_undated_item_stays_in_every_range(client):
    """An item the bank dated sits in the range of its day, and one the bank gave no day is in every file."""
    headers, account_id, _ = await _setup_user_with_deps(client)
    await _commit_review_item(account_id, "TRN-before", observed_date=date(2025, 12, 31))
    await _commit_review_item(account_id, "TRN-inside", observed_date=date(2026, 1, 15))
    await _commit_review_item(account_id, "TRN-undated", **_DISMISSED)

    ranged = await client.get("/me/export", params={"from_date": "2026-01-01"}, headers=headers)

    assert sorted(row[2] for row in _read_file(ranged, "bank_items.csv")[1:]) == ["", "2026-01-15"]


async def test_the_ceiling_counts_budget_periods_and_bank_items_with_transactions(client):
    """One row of each kind makes three, so a ceiling of two refuses and names the day before the last one's day."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    assert (await _create_transaction(client, headers, account_id, category_id, dt="2025-06-15")).status_code == 201
    budget = await client.post(
        "/base-budgets",
        json={
            "name": "Once",
            "currency": "CAD",
            "recurrence_freq": "monthly",
            "recurrence_dom": 1,
            "recurs": False,
            "category_ids": [category_id],
            "period_start": "2026-01-01",
            "overall_limit": 100_000,
        },
        headers=headers,
    )
    assert budget.status_code in (200, 201), budget.text
    await _commit_review_item(account_id, "TRN-late", observed_date=date(2026, 3, 1))
    set_export_ceilings(full_export_rows=2)

    resp = await client.get("/me/export", headers=headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "This export is too large, so please choose an end date of Feb 28, 2026 or earlier, or a shorter range"


async def test_the_days_an_export_of_all_time_covers_run_across_every_kind_of_dated_row(client):
    """The earliest day is a transaction's, the latest a bank item's, and a budget period between them changes nothing."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    assert (await _create_transaction(client, headers, account_id, category_id, dt="2024-03-10")).status_code == 201
    budget = await client.post(
        "/base-budgets",
        json={
            "name": "Once",
            "currency": "CAD",
            "recurrence_freq": "monthly",
            "recurrence_dom": 1,
            "recurs": False,
            "category_ids": [category_id],
            "period_start": "2025-01-01",
            "overall_limit": 100_000,
        },
        headers=headers,
    )
    assert budget.status_code in (200, 201), budget.text
    await _commit_review_item(account_id, "TRN-late", observed_date=date(2026, 3, 1))
    await _commit_review_item(account_id, "TRN-undated", **_DISMISSED)

    resp = await client.get("/me/export/days", headers=headers)

    assert resp.status_code == 200
    assert resp.json() == {"first": "2024-03-10", "last": "2026-03-01"}, "an undated bank item gives neither end"


async def test_a_user_with_no_dated_rows_exports_from_the_day_their_profile_began_to_today(client, freeze_now):
    """With no dated row there is no span, so the dates run over the profile's life, each day read in the profile timezone."""
    headers, _, _ = await _setup_user_with_deps(client)
    user_id = uuid.UUID((await client.get("/me", headers=headers)).json()["id"])
    async with TestSession() as session:
        user = await session.get_one(User, user_id)
        user.tz = "America/Toronto"
        user.created_at = datetime(2026, 1, 10, 3, 0, tzinfo=UTC)
        await session.commit()
    # Both moments fall before midnight in Toronto, so a day read in UTC would be one too late
    freeze_now(date_range, datetime(2026, 3, 15, 2, 0, tzinfo=UTC))

    resp = await client.get("/me/export/days", headers=headers)

    assert resp.status_code == 200
    assert resp.json() == {"first": "2026-01-09", "last": "2026-03-14"}


async def test_the_days_of_an_export_leave_out_the_rows_of_a_group_the_user_can_read(client):
    """Rows on a group's or another user's account are not the user's to export, so none widens the span or counts toward the ceiling."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    assert (await _create_transaction(client, headers, account_id, category_id, dt="2024-03-10")).status_code == 201
    await _commit_review_item(account_id, "TRN-mine", observed_date=date(2025, 6, 1))
    group = await create_group(client, headers)
    joint = await seed_group_account(client, headers, group, name="Joint")
    shared_category = await seed_group_category(client, headers, group, name="Shared outings")
    await seed_group_base_budget(client, headers, group, [shared_category], name="Shared budget", period_start=date(2012, 1, 1))
    assert (await _create_transaction(client, headers, joint, category_id, dt="2013-02-02")).status_code == 201
    # A bank item can name this user as its owner while it sits on an account that is not theirs, so only its account keeps it out
    user_id = uuid.UUID((await client.get("/me", headers=headers)).json()["id"])
    theirs = await _commit_other_users_account()
    await _commit_review_item(joint, "TRN-group", observed_date=date(2011, 5, 5), owner_id=user_id)
    await _commit_review_item(theirs.id, "TRN-theirs", observed_date=date(2030, 5, 5), owner_id=user_id)
    set_export_ceilings(full_export_rows=2)

    days = await client.get("/me/export/days", headers=headers)
    export = await client.get("/me/export", headers=headers)

    assert days.json() == {"first": "2024-03-10", "last": "2025-06-01"}
    assert export.status_code == 200, "only the two rows of the user's own count against a ceiling of two"


async def test_the_days_of_an_export_need_a_signed_in_user(client):
    """The span is the user's own data, so it is not served without a session."""
    resp = await client.get("/me/export/days")

    assert resp.status_code == 401
