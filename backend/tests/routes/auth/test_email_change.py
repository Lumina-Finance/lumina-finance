"""Changing the account's email: asked for while signed in, confirmed from the new address"""

import asyncio
import importlib
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import aiosmtplib
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, event, func, select, update

from app.email_change_hook import EmailChange, observe_email_changes
from app.main import app
from app.models.auth import EmailChangeRequest, PasswordCredential, PasswordResetToken, TotpCredential
from app.routes.auth.cookie_helpers import KNOWN_BROWSER_COOKIE_KEY
from app.services.auth import email_change
from app.services.auth.known_browser import SHARED_BUCKET, sign_in_bucket
from app.services.auth.mfa_challenge import issue_reauth_stepup_proof
from app.signup_check_hook import SignupAttempt, SignupKind
from tests.conftest import TestSession, scoped_engine
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _assert_session_works,
    _count_sign_in_provider_links,
    _create_user,
    _enroll,
    _fresh_totp_code,
    _get_auth_header,
    _get_browser_lockout,
    _get_login_lockout,
    _get_step_up_lockout,
    _link_sign_in_providers,
    _seed_reset_token,
    _sign_in_again,
    sign_up_confirmed,
)
from tests.routes.support.auth_helpers import _refresh_session
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.support.mailbox import mailbox
from tests.routes.support.signup_check_helpers import allow_every_address, install_signup_check

# The auth package exports a function under this module's name, so an import would give the function
password_change_service = importlib.import_module("app.services.auth.change_password")

_CHANGE = "/auth/email/change"
_CONFIRM = "/auth/email/change/confirm"
_OLD_EMAIL = SIGNUP_PAYLOAD["email"]
_NEW_EMAIL = "new.address@example.com"
_PASSWORD = SIGNUP_PAYLOAD["password"]
_NEW_PASSWORD = "NewSecurePass456!"
_WRONG_PASSWORD = "WrongPassword123!"
_INVALID_LINK = "Invalid or expired confirmation link"


async def _request_change(client, auth, new_email: str = _NEW_EMAIL, *, password: str = _PASSWORD):
    """Ask for the new address, stepping up with the account's password"""
    return await client.post(_CHANGE, headers=auth, json={"new_email": new_email, "step_up": {"password": password}})


async def _confirm(client, token: str):
    """Open the emailed link, as a person does with or without a session"""
    return await client.post(_CONFIRM, json={"token": token})


async def _sign_in(client, email: str, password: str = _PASSWORD):
    """Try to sign in with the address"""
    return await client.post("/auth/login", json={"email": email, "password": password})


async def _signed_up_and_requested(client) -> tuple[dict, str, str]:
    """Sign the default user up and ask for the new address, returning their auth header, user id and the emailed token"""
    signup = await _create_user(client)
    auth = _get_auth_header(signup)
    assert (await _request_change(client, auth)).status_code == 204
    return auth, signup.json()["user"]["id"], mailbox.confirmation_token(_NEW_EMAIL)


async def _stored_requests() -> list[EmailChangeRequest]:
    """Return every pending email change request"""
    async with TestSession() as session:
        return list((await session.scalars(select(EmailChangeRequest))).all())


async def _set_link_expiry(seconds_left: int) -> None:
    """Move every pending link's expiry to this many seconds from now"""
    async with TestSession() as session:
        await session.execute(update(EmailChangeRequest).values(expires_at=datetime.now(UTC) + timedelta(seconds=seconds_left)))
        await session.commit()


async def _drop_password(user_id: str) -> None:
    """Make the account passwordless, as one created through a sign-in provider is"""
    async with TestSession() as session:
        await session.execute(delete(PasswordCredential).where(PasswordCredential.user_id == uuid.UUID(user_id)))
        await session.commit()


async def _fresh_provider_proof(user_id: str) -> str:
    """Return the proof a fresh provider reauthentication gives the account"""
    async with TestSession() as session:
        return await issue_reauth_stepup_proof(session, uuid.UUID(user_id))


async def _live_reset_tokens(user_id: str) -> list[PasswordResetToken]:
    """Return the account's reset links that would still be accepted"""
    async with TestSession() as session:
        live = select(PasswordResetToken).where(
            PasswordResetToken.user_id == uuid.UUID(user_id),
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.expires_at > func.now(),
        )
        return list((await session.scalars(live)).all())


@dataclass
class _HeldStep:
    """The first request to reach a step, paused right after it until released"""

    held: asyncio.Event = field(default_factory=asyncio.Event)
    release: asyncio.Event = field(default_factory=asyncio.Event)
    pid: int | None = None


def _hold_after(monkeypatch, module, step: str) -> _HeldStep:
    """Pause the first request to run a service's step once that step is done, keeping every lock taken so far"""
    hold = _HeldStep()
    original = getattr(module, step)

    async def run_then_pause(db, *args):
        await original(db, *args)
        if hold.pid is None:
            hold.pid = await db.scalar(select(func.pg_backend_pid()))
            hold.held.set()
            await hold.release.wait()

    monkeypatch.setattr(module, step, run_then_pause)
    return hold


def _hold_first_confirmation(monkeypatch) -> _HeldStep:
    """Pause the first confirmation once it has ended the account's sessions, its last step before the commit

    By then it holds every lock it takes, so a request that must wait for the change queues behind it
    """
    return _hold_after(monkeypatch, email_change, "delete_all_user_auth_sessions")


async def _run_while_queueing(hold: _HeldStep, first, queued):
    """Start the first request, start the queued one once the first is held, and release it once the queued one waits on it

    Returns:
        The first request's response and the queued request's response
    """
    holding = asyncio.create_task(first())
    requests = [holding]
    try:
        async with asyncio.timeout(10):
            await hold.held.wait()
            waiting = asyncio.create_task(queued())
            requests.append(waiting)
            await _wait_until_waiting_on(hold.pid, waiting)
            hold.release.set()
            return await holding, await waiting
    finally:
        hold.release.set()
        await _cancel_unfinished(requests)


async def _confirm_while_queueing(client, hold: _HeldStep, token: str, queued):
    """Confirm the link and let the queued request wait on the held confirmation, returning both responses"""
    return await _run_while_queueing(hold, lambda: _confirm(client, token), queued)


async def _change_password(client, auth):
    """Change the password from the signed-in device"""
    return await client.patch("/auth/password", headers=auth, json={"current_password": _PASSWORD, "new_password": _NEW_PASSWORD})


async def _sign_out_other_devices(client, auth):
    """Sign out of every device but this one"""
    return await client.post("/auth/sessions/end-others", headers=auth, json={"password": _PASSWORD})


async def _reset_password(client, _auth):
    """Reset the password through the link emailed to the account's address, as someone signed out does"""
    assert (await client.post("/auth/password/forgot", json={"email": _OLD_EMAIL})).status_code == 204
    [sent] = [sent for sent in mailbox.sent_to(_OLD_EMAIL) if "/reset-password?token=" in sent.message.text_body]
    token = sent.message.text_body.split("/reset-password?token=")[1].split()[0]
    return await client.post("/auth/password/reset", json={"token": token, "new_password": _NEW_PASSWORD})


async def _assert_link_refused(client, token: str) -> None:
    """Assert the emailed link is refused like a dead one, and nothing is pending any more"""
    refused = await _confirm(client, token)
    assert refused.status_code == 400, refused.text
    assert refused.json()["detail"] == _INVALID_LINK
    assert await _stored_requests() == []


async def test_confirm_emailed_link_signs_in_and_shows_the_new_address(client):
    """The link goes to the new address only, and once confirmed the account signs in with it and shows it"""
    _, _, token = await _signed_up_and_requested(client)
    assert mailbox.sent_to(_OLD_EMAIL) == [], "nothing goes to the old address until the change is confirmed"

    confirmed = await _confirm(client, token)

    assert confirmed.status_code == 200
    assert confirmed.json() == {"email": _NEW_EMAIL}
    login = await _sign_in(client, _NEW_EMAIL)
    assert login.status_code == 200
    me = await client.get("/me", headers=_get_auth_header(login))
    assert me.json()["email"] == _NEW_EMAIL


async def test_request_never_confirmed_keeps_the_old_address_and_sign_in(client):
    """Asking is not changing: the account keeps its address and signs in as before until the link is opened"""
    await _signed_up_and_requested(client)

    old = await _sign_in(client, _OLD_EMAIL)
    new = await _sign_in(client, _NEW_EMAIL)

    assert old.status_code == 200
    assert (await client.get("/me", headers=_get_auth_header(old))).json()["email"] == _OLD_EMAIL
    assert new.status_code == 401


async def test_sign_in_with_the_old_address_after_confirm_refused(client):
    """The account has one address, so the old one is refused like any address with no account"""
    _, _, token = await _signed_up_and_requested(client)
    await _confirm(client, token)

    old = await _sign_in(client, _OLD_EMAIL)

    assert old.status_code == 401
    assert old.json()["detail"] == "Invalid credentials"


@pytest.mark.parametrize("taken_spelling", ["taken@example.com", "TAKEN@example.com"])
async def test_request_address_another_account_uses_answers_alike_and_sends_nothing(client, taken_spelling):
    """A free address and a taken one, in any capitals, answer alike, so the endpoint never says which addresses have accounts"""
    auth = _get_auth_header(await _create_user(client))
    await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "taken@example.com"})
    free = await _request_change(client, auth, "free@example.com")
    assert len(mailbox.sent_to("free@example.com")) == 1
    mailbox.sent.clear()

    taken = await _request_change(client, auth, taken_spelling)

    assert (taken.status_code, taken.content) == (free.status_code, free.content)
    assert set(taken.headers) == set(free.headers)
    assert mailbox.sent == [], "nothing is sent to an address another account uses"
    assert [row.new_email for row in await _stored_requests()] == [taken_spelling], "the request stores the same row either way"


async def _statements_before_response(client_headers, new_email: str) -> list[str]:
    """Return the database statements and commits a change request runs before its response starts"""
    statements: list[str] = []
    answered = False

    def record_statement(_conn, _cursor, statement, _parameters, _context, _executemany):
        """Note a statement, normalising whitespace so only its text is compared"""
        if not answered:
            statements.append(" ".join(statement.split()))

    def record_commit(_conn):
        """Note a commit, since two commits cost more than one"""
        if not answered:
            statements.append("COMMIT")

    async def tracked_app(scope, receive, send):
        """Run the app, noting when its response starts"""

        async def tracked_send(message):
            nonlocal answered
            if message["type"] == "http.response.start":
                answered = True
            await send(message)

        await app(scope, receive, tracked_send)

    event.listen(scoped_engine.sync_engine, "before_cursor_execute", record_statement)
    event.listen(scoped_engine.sync_engine, "commit", record_commit)
    try:
        async with AsyncClient(transport=ASGITransport(app=tracked_app), base_url="http://test") as tracked_client:
            response = await _request_change(tracked_client, client_headers, new_email)
    finally:
        event.remove(scoped_engine.sync_engine, "before_cursor_execute", record_statement)
        event.remove(scoped_engine.sync_engine, "commit", record_commit)
    assert response.status_code == 204
    return statements


@pytest.mark.parametrize("taken_spelling", ["taken@example.com", "TAKEN@example.com"])
async def test_request_address_another_account_uses_runs_the_same_statements_before_answering(client, taken_spelling):
    """Timing can't tell a taken address from a free one when both run identical statements and the same commit"""
    auth = _get_auth_header(await _create_user(client))
    await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "taken@example.com"})

    free = await _statements_before_response(auth, "free@example.com")
    taken = await _statements_before_response(auth, taken_spelling)

    # The listeners saw the stored request and the commits, so the comparison is not empty. Commits count
    # in the comparison too, since a second one costs more time than one
    assert any("INSERT INTO email_change_requests" in statement for statement in free)
    assert "COMMIT" in free
    assert taken == free


_REFUSED_EMAIL = "refused@example.com"


async def _refuse_one_address(email: str) -> bool:
    """Answer for a check that refuses only _REFUSED_EMAIL"""
    return email != _REFUSED_EMAIL


async def test_request_the_sign_up_check_refuses_answers_alike_and_sends_nothing(client, monkeypatch):
    """The check is told each email change, and a refused address answers and stores as an allowed one does but is sent nothing"""
    auth = _get_auth_header(await _create_user(client))
    asked = install_signup_check(monkeypatch, _refuse_one_address)
    allowed = await _request_change(client, auth, "free@example.com")
    assert len(mailbox.sent_to("free@example.com")) == 1
    mailbox.sent.clear()

    refused = await _request_change(client, auth, _REFUSED_EMAIL)

    assert asked == [
        SignupAttempt(email="free@example.com", kind=SignupKind.EMAIL_CHANGE, provider=None),
        SignupAttempt(email=_REFUSED_EMAIL, kind=SignupKind.EMAIL_CHANGE, provider=None),
    ]
    assert (refused.status_code, refused.content) == (allowed.status_code, allowed.content)
    assert set(refused.headers) == set(allowed.headers)
    assert mailbox.sent == [], "nothing is sent to an address the check refuses"
    assert [row.new_email for row in await _stored_requests()] == [_REFUSED_EMAIL], "the request stores the same row either way"


async def test_request_the_sign_up_check_refuses_runs_the_same_statements_before_answering(client, monkeypatch):
    """Timing can't tell a refused address from an allowed one when both run identical statements and the same commit"""
    auth = _get_auth_header(await _create_user(client))
    install_signup_check(monkeypatch, _refuse_one_address)

    allowed = await _statements_before_response(auth, "free@example.com")
    refused = await _statements_before_response(auth, _REFUSED_EMAIL)

    assert any("INSERT INTO email_change_requests" in statement for statement in allowed)
    assert refused == allowed


async def test_request_only_the_capitals_changed_confirms_the_new_spelling(client, monkeypatch):
    """The address belongs to the account itself in other capitals, so it is free, the check is asked, and the link is sent"""
    auth = _get_auth_header(await _create_user(client))
    shouted = "TEST@example.com"
    asked = install_signup_check(monkeypatch, allow_every_address)

    assert (await _request_change(client, auth, shouted)).status_code == 204
    assert [attempt.email for attempt in asked] == [shouted]
    confirmed = await _confirm(client, mailbox.confirmation_token(shouted))

    assert confirmed.json() == {"email": shouted}
    login = await _sign_in(client, shouted)
    assert (await client.get("/me", headers=_get_auth_header(login))).json()["email"] == shouted


async def test_request_current_spelling_refused_before_the_step_up_is_spent(client):
    """The same spelling changes nothing, so it is refused without counting a wrong password toward the lockout"""
    auth = _get_auth_header(await _create_user(client))

    resp = await _request_change(client, auth, _OLD_EMAIL, password=_WRONG_PASSWORD)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "This is already your email address. Please enter a different one"
    assert await _get_step_up_lockout(auth, _OLD_EMAIL) is None
    assert mailbox.sent == []


@pytest.mark.parametrize(
    ("step_up", "detail"),
    [(None, "Reauthentication required"), ({"password": _WRONG_PASSWORD}, "Invalid credentials")],
    ids=["missing", "wrong password"],
)
async def test_request_without_a_valid_step_up_stores_and_sends_nothing(client, monkeypatch, step_up, detail):
    """A signed-in session alone cannot redirect the account's recovery mail, nor learn what the sign-up check answers"""
    auth = _get_auth_header(await _create_user(client))
    asked = install_signup_check(monkeypatch, allow_every_address)

    resp = await client.post(_CHANGE, headers=auth, json={"new_email": _NEW_EMAIL, "step_up": step_up})

    assert resp.status_code == 401
    assert resp.json()["detail"] == detail
    assert mailbox.sent == []
    assert await _stored_requests() == []
    assert asked == [], "the check is asked only after the step-up passes"


async def test_request_with_a_second_factor_on_needs_its_code(client):
    """The password alone does not step up an account with a second factor, and the password with a current code does"""
    auth, secret, _ = await _enroll(client)

    password_only = await _request_change(client, auth)
    assert password_only.status_code == 400
    assert password_only.json()["detail"] == "A second factor is required"
    assert mailbox.sent_to(_NEW_EMAIL) == []
    assert await _stored_requests() == []

    # Enrolment spent the code's step, so free it for the step-up
    async with TestSession() as db:
        await db.execute(update(TotpCredential).values(last_used_step=None))
        await db.commit()
    step_up = {"password": _PASSWORD, "code": _fresh_totp_code(secret)}
    accepted = await client.post(_CHANGE, headers=auth, json={"new_email": _NEW_EMAIL, "step_up": step_up})
    assert accepted.status_code == 204
    assert len(mailbox.sent_to(_NEW_EMAIL)) == 1


async def test_request_without_a_session_refused(client):
    """Only a signed-in account can ask"""
    await _create_user(client)

    resp = await client.post(_CHANGE, json={"new_email": _NEW_EMAIL, "step_up": {"password": _PASSWORD}})

    assert resp.status_code == 401


async def test_request_passwordless_with_a_fresh_provider_proof_works_once(client):
    """With no password to send, the proof of a fresh provider sign-in authorizes one request"""
    signup = await _create_user(client)
    auth = _get_auth_header(signup)
    user_id = signup.json()["user"]["id"]
    await _link_sign_in_providers(uuid.UUID(user_id), 1)
    await _drop_password(user_id)
    body = {"new_email": _NEW_EMAIL}

    refused = await client.post(_CHANGE, headers=auth, json=body)
    assert refused.status_code == 401
    assert refused.json()["detail"] == "Reauthentication required"
    assert mailbox.sent == []

    proof = await _fresh_provider_proof(user_id)
    client.cookies.set("oidc_reauth_stepup", proof)
    accepted = await client.post(_CHANGE, headers=auth, json=body)
    assert accepted.status_code == 204
    assert len(mailbox.sent_to(_NEW_EMAIL)) == 1

    client.cookies.set("oidc_reauth_stepup", proof)
    replayed = await client.post(_CHANGE, headers=auth, json=body)
    assert replayed.status_code == 401


async def test_request_passwordless_at_its_cap_keeps_the_provider_proof(client, monkeypatch):
    """A request refused for the cap is turned away before the proof is checked, so the same proof works once there is room"""
    monkeypatch.setattr(email_change, "EMAIL_CHANGE_DAILY_LIMIT", 1)
    signup = await _create_user(client)
    auth = _get_auth_header(signup)
    user_id = signup.json()["user"]["id"]
    assert (await _request_change(client, auth, "first@example.com")).status_code == 204
    await _link_sign_in_providers(uuid.UUID(user_id), 1)
    await _drop_password(user_id)
    proof = await _fresh_provider_proof(user_id)

    client.cookies.set("oidc_reauth_stepup", proof)
    capped = await client.post(_CHANGE, headers=auth, json={"new_email": _NEW_EMAIL})
    monkeypatch.setattr(email_change, "EMAIL_CHANGE_DAILY_LIMIT", 2)
    client.cookies.set("oidc_reauth_stepup", proof)
    with_room = await client.post(_CHANGE, headers=auth, json={"new_email": _NEW_EMAIL})

    assert capped.status_code == 429
    assert with_room.status_code == 204
    assert len(mailbox.sent_to(_NEW_EMAIL)) == 1


async def test_confirm_reused_or_guessed_link_refused(client):
    """A second use of the same link is refused, and so is a guess"""
    _, _, token = await _signed_up_and_requested(client)
    assert (await _confirm(client, token)).status_code == 200

    reused = await _confirm(client, token)
    guessed = await _confirm(client, "not-a-token")

    for refused in (reused, guessed):
        assert refused.status_code == 400
        assert refused.json()["detail"] == _INVALID_LINK


async def test_confirm_twice_at_once_changes_the_address_once(client, monkeypatch):
    """The second opening of the link queues behind the first, then finds the link spent"""
    _, _, token = await _signed_up_and_requested(client)
    hold = _hold_first_confirmation(monkeypatch)

    first, second = await _confirm_while_queueing(client, hold, token, lambda: _confirm(client, token))

    assert first.status_code == 200
    assert first.json() == {"email": _NEW_EMAIL}
    assert second.status_code == 400
    assert second.json()["detail"] == _INVALID_LINK
    assert (await _sign_in(client, _NEW_EMAIL)).status_code == 200


async def test_confirm_a_minute_before_expiry_changes_the_address(client):
    """A link near the end of its time still works"""
    _, _, token = await _signed_up_and_requested(client)
    await _set_link_expiry(60)

    resp = await _confirm(client, token)

    assert resp.status_code == 200
    assert resp.json() == {"email": _NEW_EMAIL}


async def test_confirm_past_expiry_refused_and_keeps_the_old_address(client):
    """A link past its end is refused like any other bad link, and the account keeps its address"""
    _, _, token = await _signed_up_and_requested(client)
    await _set_link_expiry(-1)

    resp = await _confirm(client, token)

    assert resp.status_code == 400
    assert resp.json()["detail"] == _INVALID_LINK
    assert (await _sign_in(client, _OLD_EMAIL)).status_code == 200


async def test_request_again_replaces_the_pending_link(client):
    """The account has one pending request, so the link of an earlier one is dead"""
    auth, _, first_token = await _signed_up_and_requested(client)
    assert (await _request_change(client, auth, "second.choice@example.com")).status_code == 204
    second_token = mailbox.confirmation_token("second.choice@example.com")

    assert len(await _stored_requests()) == 1
    stale = await _confirm(client, first_token)
    assert stale.status_code == 400
    assert stale.json()["detail"] == _INVALID_LINK
    assert (await _confirm(client, second_token)).json() == {"email": "second.choice@example.com"}


async def test_confirm_address_taken_meanwhile_refused_and_changes_nothing(client):
    """Another account can register the address while the link waits, and the refusal looks like any other bad link"""
    auth, user_id, token = await _signed_up_and_requested(client)
    reset_token = await _seed_reset_token(uuid.UUID(user_id))
    await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "New.Address@example.com"})
    for address in (_OLD_EMAIL, _NEW_EMAIL):
        await _sign_in(client, address, _WRONG_PASSWORD)
    lockouts = [(await _get_browser_lockout(client, address)).failed_attempt_count for address in (_OLD_EMAIL, _NEW_EMAIL)]
    assert lockouts == [1, 1]

    resp = await _confirm(client, token)

    assert resp.status_code == 400
    assert resp.json()["detail"] == _INVALID_LINK
    assert await _stored_requests() == [], "the refused link is spent"
    assert (await client.get("/me", headers=auth)).json()["email"] == _OLD_EMAIL
    await _assert_session_works(client, (auth, ""))
    assert (await client.post("/auth/password/reset/check", json={"token": reset_token})).status_code == 200, "a refused change ends nothing"
    for address in (_OLD_EMAIL, _NEW_EMAIL):
        assert (await _get_browser_lockout(client, address)).failed_attempt_count == 1, f"a refused change keeps the lockout count of {address}"


async def test_confirm_ends_every_session_of_the_account_and_no_other_users(client):
    """Whoever opens the link, every device of the account is signed out, the requester's included"""
    signup = await _create_user(client)
    requester = (_get_auth_header(signup), signup.cookies["refresh_token"])
    other_device = await _sign_in_again(client)
    bystander_signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "bystander@example.com"})
    bystander = (_get_auth_header(bystander_signup), bystander_signup.cookies["refresh_token"])
    assert (await _request_change(client, requester[0])).status_code == 204

    assert (await _confirm(client, mailbox.confirmation_token(_NEW_EMAIL))).status_code == 200

    for ended in (requester, other_device):
        assert (await client.get("/auth/2fa/status", headers=ended[0])).status_code == 401, "the access token is refused"
        assert (await _refresh_session(client, ended[1])).status_code == 401, "the session cannot refresh"
    await _assert_session_works(client, bystander)
    assert (await _refresh_session(client, bystander[1])).status_code == 200


async def test_confirm_ends_the_unused_reset_links_of_the_account_only(client):
    """A reset link emailed to the old address must not sign anyone in once the address has moved on"""
    _, user_id, token = await _signed_up_and_requested(client)
    old_mailbox_link = await _seed_reset_token(uuid.UUID(user_id))
    bystander = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "bystander@example.com"})
    bystander_link = await _seed_reset_token(uuid.UUID(bystander.json()["user"]["id"]), "bystander-reset-token")

    await _confirm(client, token)

    dead = await client.post("/auth/password/reset/check", json={"token": old_mailbox_link})
    assert dead.status_code == 400
    assert dead.json()["detail"] == "Invalid or expired reset token"
    assert (await client.post("/auth/password/reset/check", json={"token": bystander_link})).status_code == 200


@pytest.mark.parametrize("spelling", [_OLD_EMAIL, _OLD_EMAIL.upper()], ids=["same capitals", "other capitals"])
async def test_confirm_with_a_reset_request_for_the_old_address_at_once_sends_it_no_working_link(client, monkeypatch, spelling):
    """A reset request for the old address, in any capitals, arriving mid-change waits for it, then finds no account"""
    _, user_id, token = await _signed_up_and_requested(client)
    hold = _hold_first_confirmation(monkeypatch)

    async def request_reset_for_old_address():
        return await client.post("/auth/password/forgot", json={"email": spelling})

    confirmed, reset = await _confirm_while_queueing(client, hold, token, request_reset_for_old_address)

    assert (confirmed.status_code, reset.status_code) == (200, 204)
    reset_mails = [sent for sent in mailbox.sent_to(_OLD_EMAIL) if "/reset-password?token=" in sent.message.text_body]
    assert reset_mails == [], "the old mailbox is sent no reset link once the change commits"
    assert await _live_reset_tokens(user_id) == [], "the account has no reset link that would still be accepted"


async def test_confirm_leaves_another_users_pending_request_working(client):
    """Confirming claims only the link's own request, so another account's link still confirms afterwards"""
    _, _, token = await _signed_up_and_requested(client)
    bystander = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "bystander@example.com"})
    assert (await _request_change(client, _get_auth_header(bystander), "bystander.new@example.com")).status_code == 204
    bystander_token = mailbox.confirmation_token("bystander.new@example.com")

    assert (await _confirm(client, token)).status_code == 200

    assert (await _confirm(client, bystander_token)).json() == {"email": "bystander.new@example.com"}


@pytest.mark.parametrize(
    ("end_sessions", "password"),
    [(_change_password, _NEW_PASSWORD), (_sign_out_other_devices, _PASSWORD), (_reset_password, _NEW_PASSWORD)],
    ids=["password change", "signing out other devices", "password reset"],
)
async def test_link_opened_after_the_owner_ends_sessions_refused_and_keeps_the_old_address(client, end_sessions, password):
    """Someone who knew the old password asked for the change, so locking them out must also stop their link"""
    auth, _, token = await _signed_up_and_requested(client)
    assert len(await _stored_requests()) == 1

    ended = await end_sessions(client, auth)

    assert ended.status_code == 204, ended.text
    await _assert_link_refused(client, token)
    assert (await _sign_in(client, _OLD_EMAIL, password)).status_code == 200
    assert (await _sign_in(client, _NEW_EMAIL, password)).status_code == 401


async def test_link_opened_after_signing_out_still_changes_the_address(client):
    """Signing out one device isn't locking anyone out, and the link is meant to open without a session"""
    auth, _, token = await _signed_up_and_requested(client)
    assert (await client.post("/auth/logout")).status_code == 200
    assert (await client.get("/auth/2fa/status", headers=auth)).status_code == 401, "the session that asked is gone"

    assert (await _confirm(client, token)).json() == {"email": _NEW_EMAIL}


async def test_password_change_leaves_another_users_pending_request_working(client):
    """Only the account whose sessions end loses its pending change"""
    auth, _, _ = await _signed_up_and_requested(client)
    bystander = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "bystander@example.com"})
    assert (await _request_change(client, _get_auth_header(bystander), "bystander.new@example.com")).status_code == 204

    assert (await _change_password(client, auth)).status_code == 204

    bystander_token = mailbox.confirmation_token("bystander.new@example.com")
    assert (await _confirm(client, bystander_token)).json() == {"email": "bystander.new@example.com"}


async def test_cleanup_deletes_expired_requests_and_skips_one_another_flow_holds(client):
    """A server start holds the requests of several accounts, so a cleanup waiting on one could deadlock with it"""
    _, user_id, _ = await _signed_up_and_requested(client)
    bystander = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "bystander@example.com"})
    assert (await _request_change(client, _get_auth_header(bystander), "bystander.new@example.com")).status_code == 204
    await _set_link_expiry(-1)

    async with TestSession() as holder, TestSession() as cleaner:
        await holder.execute(select(EmailChangeRequest).where(EmailChangeRequest.user_id == uuid.UUID(user_id)).with_for_update())
        async with asyncio.timeout(10):
            await email_change.delete_expired_email_change_requests(cleaner)
            await cleaner.commit()

    assert [stored.user_id for stored in await _stored_requests()] == [uuid.UUID(user_id)]


async def test_link_opened_during_a_password_change_waits_and_is_refused(client, monkeypatch):
    """The confirmation takes the user's row before its request, as the password change does, so neither deadlocks"""
    auth, _, token = await _signed_up_and_requested(client)
    hold = _hold_after(monkeypatch, password_change_service, "lock_user_for_session_changes")

    changed, confirmed = await _run_while_queueing(hold, lambda: _change_password(client, auth), lambda: _confirm(client, token))

    assert (changed.status_code, confirmed.status_code) == (204, 400)
    assert confirmed.json()["detail"] == _INVALID_LINK
    assert (await _sign_in(client, _OLD_EMAIL, _NEW_PASSWORD)).status_code == 200


async def test_password_reset_during_a_confirmation_waits_and_finds_its_link_used(client, monkeypatch):
    """Both write the account's reset link, so the reset waits for the user's row before it claims the link"""
    _, user_id, token = await _signed_up_and_requested(client)
    reset_link = await _seed_reset_token(uuid.UUID(user_id))
    hold = _hold_after(monkeypatch, email_change, "lock_user_for_session_changes")

    async def reset():
        return await client.post("/auth/password/reset", json={"token": reset_link, "new_password": _NEW_PASSWORD})

    confirmed, refused = await _confirm_while_queueing(client, hold, token, reset)

    assert (confirmed.status_code, refused.status_code) == (200, 400)
    assert (await _sign_in(client, _NEW_EMAIL)).status_code == 200, "the password is unchanged"


async def test_password_change_during_a_confirmation_waits_and_both_finish(client, monkeypatch):
    """Both clear the address's sign-in lockouts, so the password change waits for the user's row before it clears them"""
    auth, _, token = await _signed_up_and_requested(client)
    client.cookies.clear()
    await _sign_in(client, _OLD_EMAIL, _WRONG_PASSWORD)
    assert await _get_login_lockout(_OLD_EMAIL) is not None, "a stranger's failure left a count for both to clear"
    hold = _hold_after(monkeypatch, email_change, "lock_user_for_session_changes")

    confirmed, changed = await _confirm_while_queueing(client, hold, token, lambda: _change_password(client, auth))

    assert (confirmed.status_code, changed.status_code) == (200, 204)
    assert (await _sign_in(client, _NEW_EMAIL, _NEW_PASSWORD)).status_code == 200


async def test_signing_out_other_devices_during_a_confirmation_waits_and_both_finish(client, monkeypatch):
    """Ending sessions takes the user's row before it deletes the pending request, or it would deadlock with the confirmation"""
    auth, _, token = await _signed_up_and_requested(client)
    hold = _hold_after(monkeypatch, email_change, "lock_user_for_session_changes")

    confirmed, ended = await _confirm_while_queueing(client, hold, token, lambda: _sign_out_other_devices(client, auth))

    assert (confirmed.status_code, ended.status_code) == (200, 204)
    assert (await _sign_in(client, _NEW_EMAIL)).status_code == 200


async def test_request_under_way_during_a_password_change_refused_and_stores_nothing(client, monkeypatch):
    """A request that passed its step-up with the old password can't store its link once the change has dropped the pending one"""
    auth = _get_auth_header(await _create_user(client))
    hold = _hold_after(monkeypatch, password_change_service, "delete_other_user_auth_sessions")

    changed, requested = await _run_while_queueing(hold, lambda: _change_password(client, auth), lambda: _request_change(client, auth))

    assert (changed.status_code, requested.status_code) == (204, 401)
    assert requested.json()["detail"] == "Reauthentication required"
    assert "WWW-Authenticate" not in requested.headers, "the app doesn't resend the spent step-up"
    assert await _stored_requests() == []
    assert mailbox.sent_to(_NEW_EMAIL) == []


async def test_confirm_clears_the_sign_in_lockout_of_both_addresses_in_every_bucket(client):
    """Failures against either address before the change, from the owner's browser or a stranger's, never lock out the new one"""
    _, _, token = await _signed_up_and_requested(client)
    await _sign_in(client, _OLD_EMAIL, _WRONG_PASSWORD)
    owners_bucket = sign_in_bucket(client.cookies.get(KNOWN_BROWSER_COOKIE_KEY), _OLD_EMAIL)
    client.cookies.clear()
    await _sign_in(client, _OLD_EMAIL, _WRONG_PASSWORD)
    await _sign_in(client, _NEW_EMAIL, _WRONG_PASSWORD)
    counted = [(_OLD_EMAIL, owners_bucket), (_OLD_EMAIL, SHARED_BUCKET), (_NEW_EMAIL, SHARED_BUCKET)]
    for address, bucket in counted:
        assert await _get_login_lockout(address, bucket) is not None, f"{address} has a count to clear"

    await _confirm(client, token)

    for address, bucket in counted:
        assert await _get_login_lockout(address, bucket) is None, f"{address} is cleared in every bucket"


async def test_confirm_keeps_the_accounts_linked_sign_in_providers(client):
    """A provider identity is keyed by its subject, so it keeps signing the account in under the new address"""
    _, user_id, token = await _signed_up_and_requested(client)
    await _link_sign_in_providers(uuid.UUID(user_id), 1)

    await _confirm(client, token)

    assert await _count_sign_in_provider_links(uuid.UUID(user_id)) == (1, 1)


async def test_emails_of_a_change_say_only_what_each_recipient_needs(client):
    """The new address gets the link and how long it works, and the old address learns of the change afterwards with no link"""
    _, _, token = await _signed_up_and_requested(client)
    (confirmation,) = mailbox.sent_to(_NEW_EMAIL)
    assert confirmation.message.subject == "Confirm your new email"
    assert f"/confirm-new-email?token={token}" in confirmation.message.text_body
    assert "15 minutes" in confirmation.message.text_body
    assert _OLD_EMAIL not in confirmation.message.text_body + (confirmation.message.html_body or "")
    (stored,) = await _stored_requests()
    assert timedelta(seconds=840) < stored.expires_at - datetime.now(UTC) <= timedelta(seconds=900), "the link lasts 15 minutes"

    await _confirm(client, token)

    (notice,) = mailbox.sent_to(_OLD_EMAIL)
    assert notice.message.subject == "Your email was changed"
    for body in (notice.message.text_body, notice.message.html_body or ""):
        assert _NEW_EMAIL in body
        assert "http" not in body, "the notice has no link to act on"


async def test_observers_after_a_confirm_hear_of_the_change_once(client, email_changes):
    """Code outside the app is told once the change is saved, with both addresses and the account"""
    _, user_id, token = await _signed_up_and_requested(client)
    assert email_changes == []

    await _confirm(client, token)
    await _confirm(client, token)

    assert email_changes == [EmailChange(user_id=uuid.UUID(user_id), old_email=_OLD_EMAIL, new_email=_NEW_EMAIL)]


async def test_confirm_with_a_failing_observer_still_changes_the_address_and_logs_no_address(client, email_changes, caplog):
    """An observer's error is logged by its class alone, even when it quotes an address, and never fails the confirmation"""

    def broken(change: EmailChange) -> None:
        raise ValueError(f"cannot reach {change.old_email} or {change.new_email}")

    observe_email_changes(broken)
    _, _, token = await _signed_up_and_requested(client)

    with caplog.at_level(logging.DEBUG):
        resp = await _confirm(client, token)

    assert resp.status_code == 200
    assert resp.json() == {"email": _NEW_EMAIL}
    assert "ValueError" in caplog.text
    for address in (_OLD_EMAIL, _NEW_EMAIL):
        assert address not in caplog.text
    assert (await _sign_in(client, _NEW_EMAIL)).status_code == 200


async def test_request_failed_send_logs_the_class_and_keeps_the_row(client, caplog, monkeypatch):
    """The mail library's error quotes the address, so only its class is logged, and the answer is the one a working send gives"""
    auth = _get_auth_header(await _create_user(client))
    error = aiosmtplib.SMTPRecipientsRefused([aiosmtplib.SMTPRecipientRefused(550, "Mailbox unavailable", _NEW_EMAIL)])
    assert _NEW_EMAIL in str(error), "the error carries the address, so only the log decides whether it leaks"

    async def refuse(recipient, message):
        raise error

    monkeypatch.setattr(mailbox, "send", refuse)
    with caplog.at_level(logging.DEBUG):
        resp = await _request_change(client, auth)

    assert resp.status_code == 204
    assert "SMTPRecipientsRefused" in caplog.text
    assert _NEW_EMAIL not in caplog.text
    assert len(await _stored_requests()) == 1, "a free address keeps its row after a failed send, as a taken one keeps its row"


async def test_confirm_failed_notice_logs_the_class_and_the_change_stands(client, caplog, monkeypatch):
    """The old mailbox may be gone, and that must not undo the change or put either address in the log"""
    _, _, token = await _signed_up_and_requested(client)
    error = aiosmtplib.SMTPRecipientsRefused([aiosmtplib.SMTPRecipientRefused(550, "Mailbox unavailable", _OLD_EMAIL)])

    async def refuse(recipient, message):
        raise error

    monkeypatch.setattr(mailbox, "send", refuse)
    with caplog.at_level(logging.DEBUG):
        resp = await _confirm(client, token)

    assert resp.status_code == 200
    assert "SMTPRecipientsRefused" in caplog.text
    for address in (_OLD_EMAIL, _NEW_EMAIL):
        assert address not in caplog.text
    assert (await _sign_in(client, _NEW_EMAIL)).status_code == 200
