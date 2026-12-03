"""GET /me/action-status, whether an action is open to the signed-in user before they press its control

The sentence of a closed action is the one the server's refusal of the same action gives, since the
probe and the route find it with the same function. Asking changes nothing and counts nothing
"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.allowance_hook import AllowanceKind
from app.models.auth import EmailChangeRequestRecord
from app.models.bank_sync_job import BankSyncJob
from app.routes.action_status.router import MAX_ACTIONS_ASKED
from app.schemas.action_status import ActionName
from app.services.action_status import PROBES
from app.services.auth import email_change
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _get_auth_header
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check, limit_stored_transactions
from tests.routes.support.bank_sync_helpers import _commit_link, _commit_listed_connection, _new_account, _sign_up
from tests.routes.transactions._helpers import _create_transaction, _setup_user_with_deps
from tests.routes.transactions._import_helpers import _list_transactions

# 09:00 in Toronto, years ahead so nothing it stores has expired on the real clock
_NINE_AM = datetime(2030, 11, 28, 14, 0, tzinfo=UTC)


async def _ask(client, headers, *actions: str):
    """Ask whether each action is open"""
    return await client.get("/me/action-status", params={"action": list(actions)}, headers=headers)


def test_every_action_a_page_may_ask_about_has_a_probe():
    """An action in the list with no probe would answer every ask with a server error"""
    assert set(PROBES) == set(ActionName)


async def test_every_action_is_open_without_a_check(client):
    """A server with no allowance check leaves every action open, with no sentence and no time"""
    headers = _get_auth_header(await _create_user(client))

    response = await _ask(client, headers, *(action.value for action in ActionName))

    assert response.status_code == 200, response.text
    assert response.json() == {"actions": {action.value: {"open": True, "reason": None, "reopens_at": None} for action in ActionName}}


async def test_an_action_the_check_allows_is_open(client):
    """A check refusing something else leaves Sync now open"""
    headers = _get_auth_header(await _create_user(client))
    install_check(refused={AllowanceKind.INSIGHTS})

    response = await _ask(client, headers, "sync_now")

    assert response.json()["actions"]["sync_now"]["open"] is True


async def test_sync_now_the_check_refuses_is_closed_with_the_sentence_the_refusal_gives(client):
    """The tooltip's sentence and the refusal's are equal, the second sent straight to the server as a script would"""
    headers, user_id = await _sign_up(client)
    account_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, discovered_at=datetime.now(UTC))
    await _commit_link(account_id, connection)
    install_check(refused={AllowanceKind.BANK_SYNC})

    answer = (await _ask(client, headers, "sync_now")).json()["actions"]["sync_now"]
    refusal = await client.post(f"/accounts/{account_id}/bank-link/sync", headers=headers)

    assert answer == {"open": False, "reason": ALLOWANCE_REASON, "reopens_at": None}
    assert refusal.status_code == 403, refusal.text
    assert refusal.json()["detail"] == answer["reason"]


async def test_asking_changes_nothing_and_counts_nothing(client):
    """The check is asked for the signed-in user alone, as a feature that counts nothing, and no job is queued"""
    headers, user_id = await _sign_up(client)
    account_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, discovered_at=datetime.now(UTC))
    await _commit_link(account_id, connection)
    asked = install_check(refused={AllowanceKind.BANK_SYNC})

    for _ in range(3):
        await _ask(client, headers, "sync_now")

    assert {(request.user_id, request.kind, request.held, request.adding) for request in asked} == {(user_id, AllowanceKind.BANK_SYNC, None, 0)}
    async with TestSession() as session:
        assert await session.scalar(select(func.count()).select_from(BankSyncJob)) == 0


async def test_an_action_asked_twice_is_answered_once(client):
    """Repeating a name in the question costs the check one ask"""
    headers = _get_auth_header(await _create_user(client))
    asked = install_check(refused={AllowanceKind.BANK_SYNC})

    response = await _ask(client, headers, "sync_now", "sync_now")

    assert list(response.json()["actions"]) == ["sync_now"]
    assert len(asked) == 1


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"action": "nonsense"},
        {"action": ["sync_now", "nonsense"]},
        {"action": ["sync_now"] * (MAX_ACTIONS_ASKED + 1)},
    ],
    ids=["none-asked", "unknown-action", "one-unknown-among-known", "past-the-most-one-question-holds"],
)
async def test_a_question_naming_no_action_an_unknown_one_or_too_many_is_refused_as_malformed(client, params):
    """Only the listed actions can be asked about, at least one and at most the cap in one question"""
    headers = _get_auth_header(await _create_user(client))

    response = await client.get("/me/action-status", params=params, headers=headers)

    assert response.status_code == 422


async def test_a_question_naming_the_most_actions_one_holds_is_answered(client):
    """The cap is the number that is still answered, so a change to it shows at the edge"""
    headers = _get_auth_header(await _create_user(client))

    response = await client.get("/me/action-status", params={"action": ["sync_now"] * MAX_ACTIONS_ASKED}, headers=headers)

    assert response.status_code == 200


@pytest.mark.parametrize("action", [name.value for name in ActionName])
async def test_without_sign_in_returns_401(client, action):
    """Nobody signed in is never answered, whichever action is asked about"""
    response = await client.get("/me/action-status", params={"action": action})

    assert response.status_code == 401


async def test_change_email_at_its_cap_gives_the_refusals_sentence_and_the_day_it_reopens_and_asking_records_nothing(client, freeze_now):
    """The tooltip's sentence is the 429's, the reopening is a day after the oldest request, and asking adds no request to the count"""
    headers, user_id = await _sign_up(client)
    async with TestSession() as session:
        session.add_all(EmailChangeRequestRecord(user_id=user_id, created_at=_NINE_AM + timedelta(minutes=minutes)) for minutes in (0, 30, 60))
        await session.commit()
    freeze_now(email_change, _NINE_AM + timedelta(hours=6))

    answer = (await _ask(client, headers, "change_email")).json()["actions"]["change_email"]
    refusal = await client.post(
        "/auth/email/change", headers=headers, json={"new_email": "new@example.com", "step_up": {"password": SIGNUP_PAYLOAD["password"]}}
    )

    assert answer == {"open": False, "reason": "You can change your email address again on Nov 29, 2030", "reopens_at": "2030-11-29T14:00:00Z"}
    assert refusal.status_code == 429, refusal.text
    assert refusal.json()["detail"] == answer["reason"]
    async with TestSession() as session:
        assert await session.scalar(select(func.count()).select_from(EmailChangeRequestRecord)) == 3


async def test_change_email_is_open_once_the_oldest_request_leaves_the_day(client, freeze_now):
    """A day and a minute after the first of three requests, the form is open and says nothing of the cap"""
    headers, user_id = await _sign_up(client)
    async with TestSession() as session:
        session.add_all(EmailChangeRequestRecord(user_id=user_id, created_at=_NINE_AM + timedelta(minutes=minutes)) for minutes in (0, 30, 60))
        await session.commit()
    freeze_now(email_change, _NINE_AM + timedelta(days=1, minutes=1))

    answer = (await _ask(client, headers, "change_email")).json()["actions"]["change_email"]

    assert answer == {"open": True, "reason": None, "reopens_at": None}


@pytest.mark.parametrize(
    ("action", "source", "kind", "other_action"),
    [
        pytest.param("import_bank_file", "generic", AllowanceKind.IMPORT_ROWS, "import_migration", id="bank-file"),
        pytest.param("import_migration", "firefly", AllowanceKind.MIGRATION_ROWS, "import_bank_file", id="migration"),
    ],
)
async def test_import_a_check_pauses_gives_the_sentence_the_run_is_refused_with_and_leaves_the_other_kind_open(
    client, action, source, kind, other_action
):
    """Importing a file and moving from another app are paused apart, and the ask is told a run of no rows, so nothing is counted"""
    headers = _get_auth_header(await _create_user(client))
    asked = install_check(refused={kind})

    answers = (await _ask(client, headers, action, other_action)).json()["actions"]
    refusal = await client.post("/transactions/import/runs", json={"expected_transaction_count": 3, "source": source}, headers=headers)

    assert answers[action] == {"open": False, "reason": ALLOWANCE_REASON, "reopens_at": None}
    assert answers[other_action]["open"] is True
    assert refusal.status_code == 403, refusal.text
    assert refusal.json()["detail"] == answers[action]["reason"]
    assert {(request.kind, request.held, request.adding) for request in asked[:2]} == {
        (AllowanceKind.IMPORT_ROWS, None, 0),
        (AllowanceKind.MIGRATION_ROWS, None, 0),
    }


async def test_add_transaction_at_the_ceiling_gives_the_sentence_the_create_is_refused_with_and_opens_once_room_is_freed(client):
    """Asking reads what the user holds without storing anything, and deleting a transaction opens the control again"""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    limit_stored_transactions(1)
    created = await _create_transaction(client, headers, account_id, category_id)
    assert created.status_code == 201, created.text

    answer = (await _ask(client, headers, "add_transaction")).json()["actions"]["add_transaction"]
    refusal = await _create_transaction(client, headers, account_id, category_id)

    assert answer == {"open": False, "reason": ALLOWANCE_REASON, "reopens_at": None}
    assert refusal.status_code == 403, refusal.text
    assert refusal.json()["detail"] == answer["reason"]
    assert len(await _list_transactions(client, headers)) == 1, "asking or a refused add stored a transaction"

    assert (await client.delete(f"/transactions/{created.json()['id']}", headers=headers)).status_code == 204
    assert (await _ask(client, headers, "add_transaction")).json()["actions"]["add_transaction"]["open"] is True
