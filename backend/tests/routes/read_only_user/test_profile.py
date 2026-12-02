"""What the profile and cache status tell the browser about a read-only user

The profile carries the check's reason and link for the notice on every page, and the cache status a
digest of the answer, so the browser fetches the profile again when the answer is set, changed or
lifted. With no check installed nobody is read only. A check that fails while these load is read as
no answer, so the app still loads, while every change still asks it and fails
"""

import logging
import uuid

from app.read_only_hook import set_read_only_check
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.read_only_helpers import READ_ONLY, install_read_only_check


async def _sign_up(client) -> tuple[dict, uuid.UUID]:
    """Sign up the default user and return their headers and id"""
    signup = await _create_user(client)
    return _get_auth_header(signup), uuid.UUID(signup.json()["user"]["id"])


async def test_without_a_check_nobody_is_read_only(client):
    """A server with no check sends no notice and no digest"""
    headers, _ = await _sign_up(client)

    profile = (await client.get("/me", headers=headers)).json()
    status = (await client.get("/me/cache-status", headers=headers)).json()

    assert profile["read_only"] is None
    assert status["read_only_token"] is None


async def test_profile_carries_the_title_reason_and_link_and_the_digest_follows_the_answer(client):
    """The notice holds the check's own words, and the digest changes with the answer and goes when it is lifted"""
    headers, user_id = await _sign_up(client)
    check = install_read_only_check(user_id)

    profile = (await client.get("/me", headers=headers)).json()
    first_token = (await client.get("/me/cache-status", headers=headers)).json()["read_only_token"]
    check.answer = type(READ_ONLY)(title="Another title", reason="Another reason")
    changed = (await client.get("/me", headers=headers)).json()
    second_token = (await client.get("/me/cache-status", headers=headers)).json()["read_only_token"]
    check.answer = None
    lifted = (await client.get("/me", headers=headers)).json()
    lifted_token = (await client.get("/me/cache-status", headers=headers)).json()["read_only_token"]

    assert profile["read_only"] == {
        "title": READ_ONLY.title,
        "reason": READ_ONLY.reason,
        "link_label": READ_ONLY.link_label,
        "link_url": READ_ONLY.link_url,
    }
    assert changed["read_only"] == {"title": "Another title", "reason": "Another reason", "link_label": None, "link_url": None}
    assert first_token is not None and second_token is not None and first_token != second_token, "the digest follows the answer"
    assert (lifted["read_only"], lifted_token) == (None, None), "lifting clears the notice and the digest"


async def test_a_check_that_raises_still_lets_the_app_load(client, caplog):
    """The profile and cache status load with no notice, and the failure is logged"""
    headers, _ = await _sign_up(client)

    async def failing(_user_id: uuid.UUID) -> None:
        raise ConnectionError("The check failed")

    set_read_only_check(failing)
    with caplog.at_level(logging.ERROR):
        profile = await client.get("/me", headers=headers)
        status = await client.get("/me/cache-status", headers=headers)

    assert (profile.status_code, profile.json()["read_only"]) == (200, None)
    assert (status.status_code, status.json()["read_only_token"]) == (200, None)
    assert "The read-only check failed" in caplog.text
