"""Limits on the budgets and tracked categories an import may write"""

import asyncio

from sqlalchemy import func, select

from app import statement_timeout
from app.schemas.budget import MAX_BASE_BUDGETS, MAX_BUDGET_CATEGORIES
from app.services.importers.journal import run as journal_run
from app.services.importers.journal import service as journal_service
from app.statement_timeout import STATEMENT_TIMEOUT_DETAIL
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.budget_seed_helpers import seed_base_budgets
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.tags._helpers import _create_second_user
from tests.routes.transactions._import_helpers import _GROCERIES, _commit_run, _firefly_batch, _open_run, _stage_batch


def _budget(name, category_sources=("Groceries",)):
    """Build a budget draft with one April limit"""
    return {
        "name": name,
        "currency": "CAD",
        "category_sources": list(category_sources),
        "limits": [{"start": "2026-04-01", "end": "2026-04-30", "amount": "300.000000000000"}],
        "recurrence": None,
    }


async def _stage_run_with_budgets(client, headers, budgets, categories=None):
    """Open a Firefly III run, stage one row and the given budgets, and return the run's id and the budgets response"""
    run_id = await _open_run(client, headers, 1, "firefly")
    resp = await _stage_batch(client, headers, run_id, _firefly_batch(1), "firefly")
    assert resp.status_code == 204, resp.text
    resp = await client.put(
        f"/transactions/import/runs/{run_id}/budgets",
        json={"categories": categories or [_GROCERIES], "budgets": budgets},
        headers=headers,
    )
    return run_id, resp


async def test_an_import_commits_budgets_up_to_the_most_a_person_keeps(client):
    """With 98 budgets already kept, a run of two reaches 100 and commits."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await seed_base_budgets(signup_resp.json()["user"]["id"], MAX_BASE_BUDGETS - 2)

    run_id, resp = await _stage_run_with_budgets(client, headers, [_budget("First"), _budget("Second")])
    assert resp.status_code == 204, resp.text

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    assert len((await client.get("/base-budgets", headers=headers)).json()) == MAX_BASE_BUDGETS


async def test_an_import_that_would_pass_the_most_a_person_keeps_is_refused_at_the_commit(client):
    """With 99 budgets already kept, a run of two is refused and nothing is written."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await seed_base_budgets(signup_resp.json()["user"]["id"], MAX_BASE_BUDGETS - 1)

    run_id, resp = await _stage_run_with_budgets(client, headers, [_budget("First"), _budget("Second")])
    assert resp.status_code == 204, resp.text

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert (resp.status_code, resp.json()["detail"]) == (422, f"You can keep up to {MAX_BASE_BUDGETS} budgets")
    assert len((await client.get("/base-budgets", headers=headers)).json()) == MAX_BASE_BUDGETS - 1


async def test_an_imported_budget_tracks_100_categories_and_refuses_101_at_staging(client):
    """A budget naming 101 category sources is refused when the run takes it."""
    headers = _get_auth_header(await _create_user(client))
    sources = [f"Source {index}" for index in range(MAX_BUDGET_CATEGORIES + 1)]
    categories = [{"source": source, "create": {"name": source, "kind": "expense"}} for source in sources]

    _, resp = await _stage_run_with_budgets(client, headers, [_budget("Too many", sources)], categories)
    assert resp.status_code == 422

    _, resp = await _stage_run_with_budgets(client, headers, [_budget("Just enough", sources[:MAX_BUDGET_CATEGORIES])], categories)
    assert resp.status_code == 204, resp.text


async def _put_budget_part(client, headers, run_id, start_index, names):
    """Send one part of a run's budgets and return the response"""
    return await client.put(
        f"/transactions/import/runs/{run_id}/budgets",
        json={"categories": [_GROCERIES], "budgets": [_budget(name) for name in names], "start_index": start_index},
        headers=headers,
    )


async def test_a_shorter_part_over_longer_staged_budgets_leaves_only_what_it_replaces(client):
    """With 4 budgets staged, a part of 1 starting at index 1 keeps the first and replaces the rest."""
    headers = _get_auth_header(await _create_user(client))
    run_id, resp = await _stage_run_with_budgets(client, headers, [_budget(name) for name in ("A", "B", "C", "D")])
    assert resp.status_code == 204, resp.text

    resp = await _put_budget_part(client, headers, run_id, 1, ["Replacement"])
    assert resp.status_code == 204, resp.text

    resp = await _commit_run(client, headers, run_id, "firefly")
    assert resp.status_code == 200, resp.text
    assert [budget["name"] for budget in resp.json()["budgets"]] == ["A", "Replacement"]


def _created_by_hand(category):
    """Build the request that adds a monthly budget tracking the category a create answered with"""
    return {
        "name": "By hand",
        "currency": "CAD",
        "recurrence_freq": "monthly",
        "recurrence_dom": 1,
        "category_ids": [category.json()["id"]],
    }


async def test_an_import_and_a_create_at_once_stop_at_the_most_a_person_keeps(client, monkeypatch):
    """With 99 budgets, a create sent while a run of one is saving waits for the run, then is refused. Nobody else waits."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    await seed_base_budgets(signup_resp.json()["user"]["id"], MAX_BASE_BUDGETS - 1)
    category = await client.post("/categories", json={"name": "Tracked", "kind": "expense"}, headers=headers)
    other_headers = _get_auth_header(await _create_second_user(client))
    other_category = await client.post("/categories", json={"name": "Tracked", "kind": "expense"}, headers=other_headers)
    run_id, resp = await _stage_run_with_budgets(client, headers, [_budget("Imported")])
    assert resp.status_code == 204, resp.text

    # Held once the rows of the import have marked the data of the user changed. A create does that last
    marked = asyncio.Event()
    release = asyncio.Event()
    import_pid = None
    mark_changed = journal_service.mark_import_caches_changed

    async def mark_then_pause(db, *args):
        nonlocal import_pid
        await mark_changed(db, *args)
        import_pid = await db.scalar(select(func.pg_backend_pid()))
        marked.set()
        await release.wait()

    monkeypatch.setattr(journal_service, "mark_import_caches_changed", mark_then_pause)

    # Longer than as shipped, so a loaded host still sees the create wait until the import saves
    monkeypatch.setattr(statement_timeout, "_BRIEF_LOCK_WAIT", "20s")
    budget = _created_by_hand(category)
    requests = [asyncio.create_task(_commit_run(client, headers, run_id, "firefly"))]
    try:
        async with asyncio.timeout(30):
            await marked.wait()
            requests.append(asyncio.create_task(client.post("/base-budgets", json=budget, headers=headers)))
            await _wait_until_waiting_on(import_pid, requests[1])

            others_budget = _created_by_hand(other_category)
            assert (await client.post("/base-budgets", json=others_budget, headers=other_headers)).status_code == 201
            release.set()
            imported, created = await asyncio.gather(*requests)
    finally:
        release.set()
        await _cancel_unfinished(requests)

    assert imported.status_code == 200, imported.text
    assert (created.status_code, created.json()["detail"]) == (422, f"You can keep up to {MAX_BASE_BUDGETS} budgets")
    assert len((await client.get("/base-budgets", headers=headers)).json()) == MAX_BASE_BUDGETS


async def test_a_create_gives_up_soon_on_an_import_still_writing_its_rows(client, monkeypatch):
    """An import with budgets keeps other creates waiting from its first row, which may be minutes before it ends"""
    headers = _get_auth_header(await _create_user(client))
    category = await client.post("/categories", json={"name": "Tracked", "kind": "expense"}, headers=headers)
    run_id, resp = await _stage_run_with_budgets(client, headers, [_budget("Imported")])
    assert resp.status_code == 204, resp.text

    started = asyncio.Event()
    release = asyncio.Event()
    write_rows = journal_run.write_journal_transactions

    async def pause_then_write(*args):
        started.set()
        await release.wait()
        return await write_rows(*args)

    monkeypatch.setattr(journal_run, "write_journal_transactions", pause_then_write)
    monkeypatch.setattr(statement_timeout, "_BRIEF_LOCK_WAIT", "100ms")
    importing = asyncio.create_task(_commit_run(client, headers, run_id, "firefly"))
    try:
        async with asyncio.timeout(30):
            await started.wait()
            refused = await client.post("/base-budgets", json=_created_by_hand(category), headers=headers)
        release.set()
        imported = await importing
    finally:
        release.set()
        await _cancel_unfinished([importing])

    assert (refused.status_code, refused.json()["detail"]) == (503, STATEMENT_TIMEOUT_DETAIL)
    assert imported.status_code == 200, imported.text
    created = await client.post("/base-budgets", json=_created_by_hand(category), headers=headers)
    assert created.status_code == 201, created.text
    assert sorted(budget["name"] for budget in (await client.get("/base-budgets", headers=headers)).json()) == ["By hand", "Imported"]
