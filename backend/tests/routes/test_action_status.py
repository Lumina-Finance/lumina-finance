"""GET /me/action-status, whether an action is open to the signed-in user before they press its control

The sentence of a closed action is the one the server's refusal of the same action gives, since the
probe and the route find it with the same function. Asking changes nothing and counts nothing
"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.allowance_hook import AllowanceKind
from app.models.bank_sync_job import BankSyncJob
from app.schemas.action_status import ActionName
from app.services.action_status import PROBES
from tests.conftest import TestSession
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.routes.support.bank_sync_helpers import _commit_link, _commit_listed_connection, _new_account, _sign_up


async def _ask(client, headers, *actions: str):
    """Ask whether each action is open"""
    return await client.get("/me/action-status", params={"action": list(actions)}, headers=headers)


def test_every_action_a_page_may_ask_about_has_a_probe():
    """An action in the list with no probe would answer every ask with a server error"""
    assert set(PROBES) == set(ActionName)


async def test_every_action_is_open_without_a_check(client):
    """A server with no allowance check leaves every action open, with no sentence and no time"""
    headers = _get_auth_header(await _create_user(client))

    response = await _ask(client, headers, "sync_now")

    assert response.status_code == 200, response.text
    assert response.json() == {"actions": {"sync_now": {"open": True, "reason": None, "reopens_at": None}}}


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
    [{}, {"action": "nonsense"}, {"action": ["sync_now", "nonsense"]}],
    ids=["none-asked", "unknown-action", "one-unknown-among-known"],
)
async def test_a_question_naming_no_action_or_an_unknown_one_is_refused_as_malformed(client, params):
    """Only the listed actions can be asked about, and at least one"""
    headers = _get_auth_header(await _create_user(client))

    response = await client.get("/me/action-status", params=params, headers=headers)

    assert response.status_code == 422


async def test_without_sign_in_returns_401(client):
    """Nobody signed in is never answered"""
    response = await client.get("/me/action-status", params={"action": "sync_now"})

    assert response.status_code == 401
