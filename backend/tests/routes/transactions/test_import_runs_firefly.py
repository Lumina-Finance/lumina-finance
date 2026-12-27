"""Firefly III imports staged as a run and committed in one transaction

Rows take the shape the import screen sends for a real export: amounts already unescaped, the
transaction currency and any foreign amount as the export states them, and every imported
account named by its mapping source
"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from app.schemas.import_run import MAX_JOURNAL_BUDGETS
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _get_auth_header
from tests.routes.transactions._helpers import _create_account, _seed_usd_currency, _setup_user_with_deps
from tests.routes.transactions._import_helpers import (
    _GROCERIES,
    _PAST_ABANDONMENT,
    _SHORT_OF_ABANDONMENT,
    _age_run,
    _chequing_mapping,
    _commit_run,
    _firefly_batch,
    _firefly_row,
    _open_run,
    _open_staged_run,
    _stage_batch,
)

_US_SAVINGS = {
    "source": "US Dollar Savings",
    "create": {"name": "US Dollar Savings", "account_type": "savings", "currency": "USD"},
}


def _budget(name="Food", category_sources=("Groceries",)):
    """Build a budget draft with one April limit, written the way the budgets export writes it"""
    return {
        "name": name,
        "currency": "CAD",
        "category_sources": list(category_sources),
        "limits": [{"start": "2026-04-01", "end": "2026-04-30", "amount": "300.000000000000"}],
        "recurrence": None,
    }


async def _stage(client, headers, run_id, start_row_index, rows, accounts=None, categories=None):
    """Stage one batch of Firefly III rows, mapping the chequing account and Groceries unless told otherwise"""
    resp = await _stage_batch(
        client,
        headers,
        run_id,
        {
            "accounts": accounts or [_chequing_mapping()],
            "categories": [_GROCERIES] if categories is None else categories,
            "rows": rows,
            "start_row_index": start_row_index,
        },
        "firefly",
    )
    assert resp.status_code == 204, resp.text


async def _put(client, headers, run_id, part, body):
    """Replace a run's budgets or accounts to archive"""
    resp = await client.put(f"/transactions/import/runs/{run_id}/{part}", json=body, headers=headers)
    assert resp.status_code == 204, resp.text


async def _snapshot(client, headers):
    """Return what the user holds that an import could have written"""
    return {
        "accounts": sorted(account["name"] for account in (await client.get("/accounts", headers=headers)).json()),
        "categories": sorted(category["name"] for category in (await client.get("/categories", headers=headers)).json()),
        "transactions": len((await client.get("/transactions", headers=headers)).json()),
        "budgets": len((await client.get("/base-budgets", headers=headers)).json()),
    }


async def test_a_firefly_run_commits_rows_budgets_and_archiving_from_every_batch_together(client):
    """Mappings a later batch or the budgets declare are all in place when the one commit writes."""
    await _seed_usd_currency()
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 3, "firefly")

    await _stage(
        client,
        headers,
        run_id,
        0,
        [
            _firefly_row(),
            _firefly_row(
                journal_id="2",
                type="opening balance",
                dt="2023-12-31",
                amount="4250.00",
                description='Initial balance for "Everyday Chequing"',
                source_account=None,
                source_name='Initial balance for "Everyday Chequing"',
                destination_account="Everyday Chequing",
                destination_name=None,
                category=None,
            ),
        ],
    )

    # The savings account is declared only here, and this batch reads no category
    await _stage(
        client,
        headers,
        run_id,
        2,
        [
            _firefly_row(
                journal_id="3",
                type="transfer",
                dt="2026-04-12",
                amount="243.95",
                foreign_currency_code="USD",
                foreign_amount="176.07",
                description="Move funds to US dollar savings",
                destination_account="US Dollar Savings",
                destination_name=None,
                category=None,
            )
        ],
        accounts=[_chequing_mapping(), _US_SAVINGS],
        categories=[],
    )

    # Each PUT replaces what the one before it sent, so a second send is what the commit writes
    await _put(client, headers, run_id, "budgets", {"budgets": [_budget(name="Dropped")]})
    await _put(client, headers, run_id, "archive", {"account_sources": ["Everyday Chequing"]})

    # Books is used by no row, so only the budgets declare it
    await _put(
        client,
        headers,
        run_id,
        "budgets",
        {
            "categories": [_GROCERIES, {"source": "Books", "create": {"name": "Books", "kind": "expense"}}],
            "budgets": [_budget(category_sources=("Groceries", "Books"))],
        },
    )
    await _put(client, headers, run_id, "archive", {"account_sources": ["US Dollar Savings"]})

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    summary = resp.json()
    assert {
        key: summary[key]
        for key in (
            "rows_imported",
            "transactions_created",
            "accounts_created",
            "categories_created",
            "categories_reused",
            "budgets_created",
            "accounts_archived",
            "archive_adjustments_created",
        )
    } == {
        "rows_imported": 3,
        "transactions_created": 4,
        "accounts_created": 2,
        # A new user already has Groceries, so only Books is created
        "categories_created": 1,
        "categories_reused": 1,
        "budgets_created": 1,
        "accounts_archived": 1,
        "archive_adjustments_created": 1,
    }

    chequing = (await client.get(f"/accounts/{summary['account_source_ids']['Everyday Chequing']}", headers=headers)).json()
    savings = (await client.get(f"/accounts/{summary['account_source_ids']['US Dollar Savings']}", headers=headers)).json()
    assert (chequing["current_balance"], chequing["is_archived"]) == (425000 - 4567 - 24395, False)

    # Archiving took the savings account's 176.07 back to zero, as archiving it by hand would
    assert (savings["current_balance"], savings["is_archived"]) == (0, True)

    [budget] = (await client.get("/base-budgets", headers=headers)).json()
    assert budget["name"] == "Food"
    assert sorted(budget["category_ids"]) == sorted(summary["category_source_ids"][source] for source in ("Groceries", "Books"))
    periods = (await client.get(f"/base-budgets/{budget['id']}/utilizations", headers=headers)).json()
    assert [(period["period_start"], period["period_end"], period["overall_limit"]) for period in periods] == [
        ("2026-04-01", "2026-04-30", 30000),
    ]

    # A commit whose response was lost is answered from the first, writing nothing again
    before = await _snapshot(client, headers)
    with client.expecting_no_change():
        repeat = await _commit_run(client, headers, run_id, "firefly")
    assert repeat.status_code == 200
    assert repeat.json() == summary
    assert await _snapshot(client, headers) == before


async def test_a_firefly_run_commits_more_rows_than_one_batch_carries(client):
    """The commit writes every staged row in one write, past the most one request may carry."""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 5001, "firefly")

    rows = [_firefly_row(journal_id=str(index)) for index in range(5001)]
    for start in range(0, len(rows), 2500):
        await _stage(client, headers, run_id, start, rows[start : start + 2500])

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    assert (resp.json()["rows_imported"], resp.json()["transactions_created"]) == (5001, 5001)


async def test_a_firefly_row_whose_description_and_notes_pass_the_note_limit_is_kept_with_the_start_of_them(client):
    """The description is written ahead of the notes, so together they are cut to what a note holds."""
    headers = _get_auth_header(await _create_user(client))
    description = "d" * 400
    run_id = await _open_run(client, headers, 1, "firefly")
    await _stage(client, headers, run_id, 0, [_firefly_row(description=description, notes="n" * 100 + "x" * 200)])

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    assert resp.json()["transactions_created"] == 1

    notes = [transaction["notes"] for transaction in (await client.get("/transactions", headers=headers)).json()]
    assert notes == [description + "\n" + "n" * 99]


async def _put_budgets(client, headers, run_id, start_index, names):
    """Send one part of a run's budgets, starting at the given index, and return the response"""
    return await client.put(
        f"/transactions/import/runs/{run_id}/budgets",
        json={"categories": [_GROCERIES], "budgets": [_budget(name=name) for name in names], "start_index": start_index},
        headers=headers,
    )


async def test_a_firefly_run_commits_every_part_of_its_budgets_and_a_part_sent_again_changes_nothing(client):
    """Parts sent in order land every budget, and a part whose response was lost can be sent again."""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 1, "firefly")
    await _stage(client, headers, run_id, 0, [_firefly_row()])

    for start_index, names in ((0, ["Food", "Fuel"]), (2, ["Gifts"]), (2, ["Gifts"]), (3, ["Home", "Rent"])):
        resp = await _put_budgets(client, headers, run_id, start_index, names)
        assert resp.status_code == 204, resp.text

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    assert [budget["name"] for budget in resp.json()["budgets"]] == ["Food", "Fuel", "Gifts", "Home", "Rent"]


async def test_a_firefly_run_refuses_a_part_of_budgets_that_leaves_a_gap_or_passes_the_cap(client):
    """A part may start where the staged budgets end but not past it, and the run holds at most the cap."""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 1, "firefly")
    await _stage(client, headers, run_id, 0, [_firefly_row()])

    resp = await _put_budgets(client, headers, run_id, 1, ["Food"])
    assert (resp.status_code, resp.json()["detail"]) == (422, "The budgets start past the ones already staged")

    resp = await _put_budgets(client, headers, run_id, 0, [f"Budget {index}" for index in range(MAX_JOURNAL_BUDGETS)])
    assert resp.status_code == 204, resp.text
    resp = await _put_budgets(client, headers, run_id, MAX_JOURNAL_BUDGETS, ["One too many"])
    assert (resp.status_code, resp.json()["detail"]) == (422, f"An import can take up to {MAX_JOURNAL_BUDGETS} budgets")

    # The last position the cap allows still takes a budget
    resp = await _put_budgets(client, headers, run_id, MAX_JOURNAL_BUDGETS - 1, ["Last budget"])
    assert resp.status_code == 204, resp.text


def _future_date():
    """A date well past anyone's today, whatever their time zone"""
    return (datetime.now(UTC).date() + timedelta(days=30)).isoformat()


@pytest.mark.parametrize(
    ("case", "detail"),
    [
        (
            "row",
            "Firefly III journal 2 can't be imported. Neither the amount nor the foreign amount is in the account's currency (CAD)",
        ),
        ("row-unmapped", "Firefly III journal 2 can't be imported. The category source Dining is not mapped"),
        ("budget", "The Travel budget uses the category source Travel, which has no category mapping in this import"),
        ("archive-unmapped", "Account source Holiday Fund is not an account this import creates, so it can't be archived"),
        ("archive-existing", "Account source Old Chequing is not an account this import creates, so it can't be archived"),
        (
            "archive-future",
            "The account Everyday Chequing has transactions after its archive date, so it can't be archived",
        ),
    ],
)
async def test_a_firefly_run_failing_at_any_stage_saves_nothing(client, case, detail):
    """A row, budget or archive that cannot be written leaves the user as they were, and the run open."""
    headers = _get_auth_header(await _create_user(client))
    old_account = (await _create_account(client, headers, name="Old Chequing", currency="CAD")).json()
    before = await _snapshot(client, headers)

    rows = [_firefly_row()]
    if case == "row":
        rows.append(_firefly_row(journal_id="2", amount="12.00", currency_code="EUR"))
    if case == "row-unmapped":
        rows.append(_firefly_row(journal_id="2", category="Dining"))
    if case == "archive-future":
        rows.append(_firefly_row(journal_id="2", dt=_future_date()))
    run_id = await _open_run(client, headers, len(rows), "firefly")
    await _stage(
        client,
        headers,
        run_id,
        0,
        rows,
        accounts=[
            _chequing_mapping(),
            {"source": "Old Chequing", "account_id": old_account["id"]},
        ],
    )

    budgets = [_budget()]
    if case == "budget":
        budgets.append(_budget(name="Travel", category_sources=("Travel",)))
    await _put(client, headers, run_id, "budgets", {"budgets": budgets})
    archive = {
        "archive-unmapped": ["Holiday Fund"],
        "archive-existing": ["Old Chequing"],
        "archive-future": ["Everyday Chequing"],
    }.get(case, [])
    await _put(client, headers, run_id, "archive", {"account_sources": archive})

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 422
    assert resp.json()["detail"].startswith(detail)
    assert await _snapshot(client, headers) == before

    # Still open, so the same commit answers the same way rather than from a stored summary
    again = await _commit_run(client, headers, run_id, "firefly")
    assert (again.status_code, again.json()["detail"]) == (422, resp.json()["detail"])


async def test_another_users_firefly_run_is_out_of_reach(client):
    """Every Firefly III run endpoint answers another user as if the run did not exist."""
    owner_headers, _, _ = await _setup_user_with_deps(client)
    other_headers, _, _ = await _setup_user_with_deps(client, email="other@example.com", name_prefix="Other")
    run_id = await _open_run(client, owner_headers, 1, "firefly")
    base = f"/transactions/import/runs/{run_id}"

    responses = [
        await client.post(
            f"{base}/journal/rows",
            json={
                "accounts": [_chequing_mapping()],
                "categories": [_GROCERIES],
                "rows": [_firefly_row()],
                "start_row_index": 0,
            },
            headers=other_headers,
        ),
        await client.put(f"{base}/budgets", json={"categories": [_GROCERIES], "budgets": [_budget()]}, headers=other_headers),
        await client.put(f"{base}/archive", json={"account_sources": ["Everyday Chequing"]}, headers=other_headers),
        await client.post(f"{base}/journal/commit", headers=other_headers),
        await client.get(f"{base}/journal/commit", headers=other_headers),
    ]

    assert [(resp.status_code, resp.json()["detail"]) for resp in responses] == [(404, "Import run not found")] * 5


async def test_a_firefly_run_refuses_an_outside_account_when_staged_and_takes_the_corrected_answer(client):
    """An outside answer is refused before it is kept, so the same run commits once the answer is fixed."""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 1, "firefly")
    brokerage_row = _firefly_row(source_account="Brokerage elsewhere")

    refused = await client.post(
        f"/transactions/import/runs/{run_id}/journal/rows",
        json={
            "accounts": [{"source": "Brokerage elsewhere", "outside": True}],
            "categories": [_GROCERIES],
            "rows": [brokerage_row],
            "start_row_index": 0,
        },
        headers=headers,
    )
    assert (refused.status_code, refused.json()["detail"]) == (
        422,
        "The account source Brokerage elsewhere cannot be answered as outside the tracked accounts",
    )

    brokerage = {"source": "Brokerage elsewhere", "create": {"name": "Brokerage", "account_type": "checking", "currency": "CAD"}}
    await _stage(client, headers, run_id, 0, [brokerage_row], accounts=[brokerage])
    committed = await _commit_run(client, headers, run_id, "firefly")
    assert committed.status_code == 200, committed.text
    assert committed.json()["transactions_created"] == 1


@pytest.mark.parametrize(
    ("part", "body"),
    [
        ("budgets", {"categories": [_GROCERIES], "budgets": [{**_budget(), "name": " Food"}]}),
        ("budgets", {"categories": [_GROCERIES], "budgets": [{**_budget(), "currency": "cad"}]}),
        ("budgets", {"categories": [_GROCERIES], "budgets": [_budget(category_sources=("Groceries ",))]}),
        *[
            (
                "budgets",
                {
                    "categories": [_GROCERIES],
                    "budgets": [
                        {
                            **_budget(),
                            "limits": [{"start": "2026-04-01", "end": "2026-04-30", "amount": amount}],
                        }
                    ],
                },
            )
            for amount in ("+300.00", "-1.00", "not-a-number", " 300.00", "1,300.00")
        ],
        ("archive", {"account_sources": ["Everyday Chequing "]}),
        ("archive", {"account_sources": ["Everyday Chequing", "Everyday Chequing"]}),
    ],
)
async def test_a_firefly_run_refuses_budgets_or_archiving_the_import_screen_would_have_cleaned(client, part, body):
    """Budgets and accounts to archive arrive in their one canonical form, so any other form is refused."""
    headers = _get_auth_header(await _create_user(client))
    run_id = await _open_run(client, headers, 1, "firefly")

    # Request validation answers with a list of field errors, where a refusal later on names a reason
    resp = await client.put(f"/transactions/import/runs/{run_id}/{part}", json=body, headers=headers)
    assert resp.status_code == 422
    assert isinstance(resp.json()["detail"], list)


async def _count_run_rows(run_id):
    """Return how many rows are left of a run and of what it staged, read past row-level security"""
    async with TestSession() as session:
        runs = (await session.execute(text("SELECT count(*) FROM import_runs WHERE id = :id"), {"id": run_id})).scalar_one()
        staged = (
            await session.execute(
                text("SELECT count(*) FROM import_staged_rows WHERE import_run_id = :id"),
                {"id": run_id},
            )
        ).scalar_one()
    return runs, staged


async def test_an_abandoned_run_outlasts_new_imports_and_sign_ins_and_is_still_refused(client):
    """Opening, signing in and renewing delete no run, and one left past the cutoff never lands, so nothing doubles."""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    committed = await _open_staged_run(client, headers, _firefly_batch(1), "firefly")
    summary = (await _commit_run(client, headers, committed, "firefly")).json()
    before = await _snapshot(client, headers)
    run_id = await _open_staged_run(client, headers, _firefly_batch(1), "firefly")
    recent = await _open_staged_run(client, headers, _firefly_batch(1), "firefly")
    await _age_run(committed, _PAST_ABANDONMENT)
    await _age_run(run_id, _PAST_ABANDONMENT)
    # Just short of the cutoff, so a cutoff set too short would refuse it
    await _age_run(recent, _SHORT_OF_ABANDONMENT)

    await _open_run(client, headers, 1, "firefly")
    login = await client.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]})
    assert login.status_code == 200, login.text
    client.cookies.set("refresh_token", login.cookies["refresh_token"])
    assert (await client.post("/auth/refresh")).status_code == 200
    assert await _count_run_rows(run_id) == (1, 1), "the run is left to the scheduled cleanup"

    resp = await _commit_run(client, headers, run_id, "firefly")

    assert (resp.status_code, resp.json()["detail"]) == (422, "This import expired before it was saved")
    assert await _snapshot(client, headers) == before, "the refused run writes nothing"
    with client.expecting_no_change():
        replayed = await _commit_run(client, headers, committed, "firefly")
    assert (replayed.status_code, replayed.json()) == (200, summary), "a saved run still answers its commit"
    fresh = await _commit_run(client, headers, recent, "firefly")
    assert fresh.status_code == 200, fresh.text
