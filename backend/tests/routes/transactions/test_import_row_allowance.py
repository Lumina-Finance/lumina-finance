"""What the allowance check is told when an import run opens: how many rows the run states, once, and never at the save

An import run is asked about when it opens, since a run that is staged and never saved has already
cost the work of its rows. A refusal answers 403 with the check's own sentence, and no run is opened
or staged. Imports from another app are asked apart from a bank's file or a CSV file
"""

import pytest
from sqlalchemy import func, select

from app.allowance_hook import AllowanceKind, AllowanceRequest, Refusal, set_allowance_check
from app.models.import_run import ImportRun
from tests.conftest import TestSession
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.routes.transactions._import_helpers import _commit_run, _csv_batch, _open_run, _open_staged_run

_ROW_KINDS = {AllowanceKind.IMPORT_ROWS, AllowanceKind.MIGRATION_ROWS}

# Each importer's source and the rows kind its run is asked under
_SOURCE_KINDS = [
    pytest.param("generic", AllowanceKind.IMPORT_ROWS, id="csv"),
    pytest.param("ofx", AllowanceKind.IMPORT_ROWS, id="ofx"),
    pytest.param("qif", AllowanceKind.IMPORT_ROWS, id="qif"),
    pytest.param("firefly", AllowanceKind.MIGRATION_ROWS, id="firefly"),
    pytest.param("actual_budget", AllowanceKind.MIGRATION_ROWS, id="actual-budget"),
]


async def _count_runs() -> int:
    """Return how many import runs exist, whoever owns them"""
    async with TestSession() as session:
        return await session.scalar(select(func.count()).select_from(ImportRun))


@pytest.mark.parametrize(("source", "kind"), _SOURCE_KINDS)
async def test_opening_a_run_asks_once_with_the_rows_it_states_and_the_kind_of_its_importer(client, source, kind):
    """The check is told the run's rows and nothing about what the user holds, since the check keeps its own count"""
    headers = _get_auth_header(await _create_user(client))
    asked = install_check()

    await _open_run(client, headers, 30_000, source)

    assert [(request.kind, request.held, request.adding) for request in asked] == [(kind, None, 30_000)]


@pytest.mark.parametrize(("source", "kind"), _SOURCE_KINDS)
async def test_opening_a_run_the_check_refuses_says_its_sentence_and_opens_nothing(client, source, kind):
    """A refusal is 403 with the check's sentence, no run is opened, and the same request opens once the check allows it"""
    headers = _get_auth_header(await _create_user(client))
    install_check(refused={kind})
    body = {"expected_transaction_count": 3, "source": source, "file_name": None}

    refused = await client.post("/transactions/import/runs", json=body, headers=headers)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _count_runs() == 0, "a refused import opened a run"

    install_check()
    opened = await client.post("/transactions/import/runs", json=body, headers=headers)

    assert opened.status_code == 201, opened.text


@pytest.mark.parametrize(("source", "kind"), _SOURCE_KINDS)
async def test_refusing_the_other_rows_kind_leaves_a_run_opening(client, source, kind):
    """Imports and migrations are limited apart, so a no to one kind never stops the other"""
    headers = _get_auth_header(await _create_user(client))
    other = (_ROW_KINDS - {kind}).pop()
    install_check(refused={other})

    await _open_run(client, headers, 10, source)


async def test_a_check_that_limits_the_rows_of_a_run_refuses_a_large_file_and_lets_a_small_one_in(client):
    """The size a run states decides, so 30,000 rows are refused where 5,000 rows are opened"""
    headers = _get_auth_header(await _create_user(client))

    async def check(request: AllowanceRequest) -> Refusal | None:
        return Refusal(ALLOWANCE_REASON) if request.kind == AllowanceKind.IMPORT_ROWS and request.adding > 5_000 else None

    set_allowance_check(check)

    large = await client.post("/transactions/import/runs", json={"expected_transaction_count": 30_000, "source": "generic"}, headers=headers)
    small = await client.post("/transactions/import/runs", json={"expected_transaction_count": 5_000, "source": "generic"}, headers=headers)

    assert (large.status_code, large.json()["detail"]) == (403, ALLOWANCE_REASON)
    assert small.status_code == 201, small.text


async def test_staging_and_saving_a_run_ask_nothing_more(client):
    """A run asked about once when it opened is not asked again by its batches or its save, so a run staged and never saved stays counted"""
    headers = _get_auth_header(await _create_user(client))
    asked = install_check()
    run_id = await _open_staged_run(client, headers, _csv_batch(["-1.00"]))
    assert [request.kind for request in asked if request.kind in _ROW_KINDS] == [AllowanceKind.IMPORT_ROWS], "staging asked the check"

    await _commit_run(client, headers, run_id)

    assert [(request.kind, request.adding) for request in asked if request.kind in _ROW_KINDS] == [(AllowanceKind.IMPORT_ROWS, 1)], (
        "saving asked the check"
    )
