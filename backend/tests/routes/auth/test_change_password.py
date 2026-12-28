"""Change-password route tests"""

import importlib
import uuid

import pyotp
import pytest
from sqlalchemy import func, select, update

from app.models.auth import PasswordCredential, PasswordResetToken
from app.models.auth_session import AuthSession
from app.services.auth import password_reset
from app.services.auth.password_helpers import is_password_valid
from tests.conftest import TestSession
from tests.routes.auth.test_passkeys import _seed_passkey
from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _fresh_totp_code, _get_auth_header, _get_step_up_lockout
from tests.routes.support.lock_helpers import _hold_after, _run_while_queueing
from tests.routes.support.mailbox import mailbox

# The auth package exports a function under this module's name, so an import would give the function
change_password_service = importlib.import_module("app.services.auth.change_password")

_NEW_PASSWORD = "NewSecurePass123!"
_OTHER_NEW_PASSWORD = "OtherSecurePass123!"


async def test_change_password_updates_credential(client):
    """A valid change replaces the stored hash so the new password authenticates"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert resp.status_code == 204

    user_id = uuid.UUID(signup.json()["user"]["id"])
    async with TestSession() as session:
        credential = await session.get(PasswordCredential, user_id)
        assert await is_password_valid(_NEW_PASSWORD, credential.password_hash)
        assert not await is_password_valid(SIGNUP_PAYLOAD["password"], credential.password_hash)


async def test_change_password_revokes_other_sessions(client):
    """A change signs out the user's other sessions while keeping the current one"""
    signup = await _create_user(client)
    current_headers = _get_auth_header(signup)

    # A second login opens another active session for the same user
    second_login = await client.post(
        "/auth/login",
        json={"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]},
    )
    other_headers = _get_auth_header(second_login)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers=current_headers,
    )
    assert resp.status_code == 204

    # The other session can no longer authenticate
    revoked = await client.patch(
        "/auth/password",
        json={"current_password": _NEW_PASSWORD, "new_password": "AnotherSecret123!"},
        headers=other_headers,
    )
    assert revoked.status_code == 401

    # The session that made the change is still active
    still_active = await client.patch(
        "/auth/password",
        json={"current_password": _NEW_PASSWORD, "new_password": "AnotherSecret123!"},
        headers=current_headers,
    )
    assert still_active.status_code == 204

    user_id = uuid.UUID(signup.json()["user"]["id"])
    async with TestSession() as session:
        result = await session.execute(select(AuthSession).where(AuthSession.user_id == user_id))
        assert len(result.scalars().all()) == 1


async def test_change_password_rejects_wrong_current_password(client):
    """A wrong current password is rejected with no change to the stored hash"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": "WrongPassword123!", "new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert resp.status_code == 401

    user_id = uuid.UUID(signup.json()["user"]["id"])
    async with TestSession() as session:
        credential = await session.get(PasswordCredential, user_id)
        assert await is_password_valid(SIGNUP_PAYLOAD["password"], credential.password_hash)


async def test_change_password_locks_after_repeated_wrong_password(client):
    """Wrong current passwords engage the session's lockout, so the endpoint is no unthrottled oracle"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    for _ in range(5):
        resp = await client.patch(
            "/auth/password",
            json={"current_password": "WrongPassword123!", "new_password": _NEW_PASSWORD},
            headers=headers,
        )
        assert resp.status_code == 401

    lockout = await _get_step_up_lockout(headers)
    assert lockout.locked_until is not None
    assert lockout.failed_attempt_count >= 5


async def test_change_password_clears_the_lockout_count(client):
    """A verified change forgets earlier wrong-password failures for the account's email"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    wrong = {"current_password": "WrongPassword123!", "new_password": _NEW_PASSWORD}
    for _ in range(3):
        await client.patch("/auth/password", json=wrong, headers=headers)
    assert (await _get_step_up_lockout(headers)).failed_attempt_count == 3

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert resp.status_code == 204
    assert await _get_step_up_lockout(headers) is None


async def test_change_password_wrong_password_reports_attempts_remaining(client):
    """A no-factor password change reports the remaining step-up tries so a fumble does not surprise-lock"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    countdown = []
    for _ in range(4):
        resp = await client.patch(
            "/auth/password",
            json={"current_password": "WrongPassword123!", "new_password": _NEW_PASSWORD},
            headers=headers,
        )
        assert resp.status_code == 401
        countdown.append(resp.headers["x-auth-attempts-remaining"])

    assert countdown == ["4", "3", "2", "1"]

    # The fifth wrong entry locks the session's step-up and signs every session out, and the header reports the exhausted allowance
    locking = await client.patch(
        "/auth/password",
        json={"current_password": "WrongPassword123!", "new_password": _NEW_PASSWORD},
        headers=headers,
    )
    assert locking.status_code == 401
    assert locking.headers["x-auth-attempts-remaining"] == "0"


async def test_change_password_wrong_second_factor_reports_attempts_remaining(client):
    """A wrong step-up code reports the remaining allowance so the user is warned before the lockout"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    await _enable_totp(client, headers)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD, "code": "000000"},
        headers=headers,
    )

    assert resp.status_code == 401
    assert resp.headers["x-auth-attempts-remaining"] == "4"


async def test_change_password_rejects_weak_new_password(client):
    """A new password that fails the policy is rejected before any update"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": "weak"},
        headers=headers,
    )

    assert resp.status_code == 422


async def test_change_password_requires_authentication(client):
    """The endpoint rejects callers without a bearer token"""
    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
    )

    assert resp.status_code == 401


async def _enable_totp(client, headers):
    """Enrol the authenticated user in TOTP and return the secret"""
    # The first factor steps up with the password alone at setup, before the secret is minted
    step_up = {"password": SIGNUP_PAYLOAD["password"]}
    secret = (await client.post("/auth/2fa/setup", headers=headers, json={"step_up": step_up})).json()["secret"]
    await client.post("/auth/2fa/confirm", headers=headers, json={"code": pyotp.TOTP(secret).now()})
    await client.post("/auth/2fa/complete", headers=headers)
    return secret


async def test_change_password_requires_second_factor_when_totp_enabled(client):
    """With 2FA on, a missing code is rejected while a valid code lets the change through"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    secret = await _enable_totp(client, headers)

    without_code = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers=headers,
    )
    assert without_code.status_code == 400

    with_code = await client.patch(
        "/auth/password",
        json={
            "current_password": SIGNUP_PAYLOAD["password"],
            "new_password": _NEW_PASSWORD,
            "code": _fresh_totp_code(secret),
        },
        headers=headers,
    )
    assert with_code.status_code == 204


async def test_change_password_rejects_wrong_second_factor(client):
    """With 2FA on, a wrong code is rejected"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    await _enable_totp(client, headers)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD, "code": "000000"},
        headers=headers,
    )
    assert resp.status_code == 401


async def test_change_password_requires_second_factor_when_passkey_registered(client):
    """A passkey with no TOTP still gates the change, so a passkey-only account is protected too"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    await _seed_passkey(signup.json()["user"]["id"], b"change-password-key")

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert resp.status_code == 400

    user_id = uuid.UUID(signup.json()["user"]["id"])
    async with TestSession() as session:
        credential = await session.get(PasswordCredential, user_id)
        assert await is_password_valid(SIGNUP_PAYLOAD["password"], credential.password_hash)


async def test_wrong_second_factor_401_has_no_bearer_challenge(client):
    """A wrong step-up code is a credential 401 without the bearer challenge

    The client cannot then mistake it for an expired token and resend it, which would double-count the
    failed attempt
    """
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    await _enable_totp(client, headers)

    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD, "code": "000000"},
        headers=headers,
    )

    assert resp.status_code == 401
    assert "www-authenticate" not in {name.lower() for name in resp.headers}


async def test_invalid_access_token_401_carries_bearer_challenge(client):
    """An access-token failure carries the bearer challenge, the signal the client refreshes and retries on"""
    resp = await client.patch(
        "/auth/password",
        json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD},
        headers={"Authorization": "Bearer not-a-real-token"},
    )

    assert resp.status_code == 401
    assert resp.headers.get("www-authenticate") == "Bearer"


async def test_change_password_voids_a_reset_link_sent_before_it(client):
    """A link emailed before the change can no longer replace the new password, and a new one can be asked for at once"""
    signup = await _create_user(client)
    link_token = await _request_reset_link(client)
    assert (await client.post("/auth/password/reset/check", json={"token": link_token})).status_code == 200

    changed = await _change_password(client, _get_auth_header(signup), _NEW_PASSWORD)
    opened = await client.post("/auth/password/reset", json={"token": link_token, "new_password": _OTHER_NEW_PASSWORD})

    assert changed.status_code == 204
    assert (opened.status_code, opened.json()["detail"]) == (400, "Invalid or expired reset token")
    assert (await _sign_in(client, _NEW_PASSWORD)).status_code == 200
    assert await _request_reset_link(client) != link_token


@pytest.mark.parametrize("winner", ["reset", "second device"])
async def test_change_password_under_way_is_refused_once_the_password_was_replaced(client, monkeypatch, winner):
    """A change that passed its check with the old password waits for the one saving first, then leaves that one's password"""
    changing = _get_auth_header(await _create_user(client))
    if winner == "reset":
        link_token = await _request_reset_link(client)
        hold = _hold_after(monkeypatch, password_reset, "delete_all_user_auth_sessions")

        async def replace_first():
            return await client.post("/auth/password/reset", json={"token": link_token, "new_password": _OTHER_NEW_PASSWORD})
    else:
        other_device = _get_auth_header(await _sign_in(client, SIGNUP_PAYLOAD["password"]))
        hold = _hold_after(monkeypatch, change_password_service, "delete_other_user_auth_sessions")

        async def replace_first():
            return await _change_password(client, other_device, _OTHER_NEW_PASSWORD)

    replaced, refused = await _run_while_queueing(hold, replace_first, lambda: _change_password(client, changing, _NEW_PASSWORD))

    assert replaced.is_success
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Your password was changed while this was saving. Please try again with your current password"
    assert (await _sign_in(client, _OTHER_NEW_PASSWORD)).status_code == 200


async def test_a_reset_that_waits_for_a_password_change_finds_its_link_void(client, monkeypatch):
    """A reset that opened its link before the change saved waits for the change, then leaves the changed password"""
    headers = _get_auth_header(await _create_user(client))
    link_token = await _request_reset_link(client)
    hold = _hold_after(monkeypatch, change_password_service, "delete_other_user_auth_sessions")

    changed, refused = await _run_while_queueing(
        hold,
        lambda: _change_password(client, headers, _NEW_PASSWORD),
        lambda: client.post("/auth/password/reset", json={"token": link_token, "new_password": _OTHER_NEW_PASSWORD}),
    )

    assert changed.status_code == 204
    assert (refused.status_code, refused.json()["detail"]) == (400, "Invalid or expired reset token")
    assert (await _sign_in(client, _NEW_PASSWORD)).status_code == 200


async def test_a_reset_whose_link_expires_as_a_password_change_saves_is_refused(client, monkeypatch):
    """A change leaves an expired link unmarked, so a reset that read the link while it worked checks its time again"""
    headers = _get_auth_header(await _create_user(client))
    link_token = await _request_reset_link(client)
    hash_password = password_reset.hash_password

    async def change_then_hash(password: str):
        async with TestSession() as session:
            await session.execute(update(PasswordResetToken).values(expires_at=func.clock_timestamp()))
            await session.commit()
        assert (await _change_password(client, headers, _NEW_PASSWORD)).status_code == 204
        return await hash_password(password)

    monkeypatch.setattr(password_reset, "hash_password", change_then_hash)
    refused = await client.post("/auth/password/reset", json={"token": link_token, "new_password": _OTHER_NEW_PASSWORD})

    assert (refused.status_code, refused.json()["detail"]) == (400, "Invalid or expired reset token")
    assert (await _sign_in(client, _NEW_PASSWORD)).status_code == 200


async def _change_password(client, headers, new_password: str):
    """Change the password with the one the account signed up with"""
    payload = {"current_password": SIGNUP_PAYLOAD["password"], "new_password": new_password}
    return await client.patch("/auth/password", json=payload, headers=headers)


async def _sign_in(client, password: str):
    """Try to sign in with the password"""
    return await client.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": password})


async def _request_reset_link(client) -> str:
    """Ask for a reset link and return the token in the email just sent"""
    mailbox.sent.clear()
    assert (await client.post("/auth/password/forgot", json={"email": SIGNUP_PAYLOAD["email"]})).status_code == 204
    [sent] = mailbox.sent_to(SIGNUP_PAYLOAD["email"])
    return sent.message.text_body.split("/reset-password?token=")[1].split()[0]
