"""Sign-in check tests: every sign-in and refresh asks the check, a refusal is 403 with its sentence, and a broken check lets no one in"""

import asyncio
import uuid
from types import SimpleNamespace

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func as sa_func
from sqlalchemy import select, text

from app import sign_in_check_hook
from app.allowance_hook import Refusal
from app.main import app
from app.models.auth_session import AuthSession
from app.models.auth_token import AuthToken
from app.models.base import AuthTokenKind
from app.models.user import User
from app.services.auth import webauthn as webauthn_service
from app.sign_in_check_hook import SignInAttempt
from tests.conftest import TestSession
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _create_user,
    _enroll,
    _fresh_totp_code,
    _get_auth_header,
    _hand_off,
    _pkce_pair,
    _seed_currency,
    sign_up_confirmed,
)
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    EXAMPLE_SLUG,
    _claims,
    _seed_example_provider,
    _seed_provider,
    _sign_up_through_provider,
    _start_sign_in,
)
from tests.routes.support.passkey_helpers import _build_assertion, _seed_passkey
from tests.routes.support.sign_in_check_helpers import PAUSED, allow_everyone, install_sign_in_check, refuse_everyone

_REFUSED = {"detail": PAUSED.reason}
_NATIVE = {"X-Lumina-Client": "native"}
_SIGN_IN = {"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]}


async def _session_count(user_id: str) -> int:
    """Return how many sessions the account holds, live or not"""
    async with TestSession() as session:
        return await session.scalar(select(sa_func.count()).select_from(AuthSession).where(AuthSession.user_id == uuid.UUID(user_id)))


def _assert_refused_with_no_session_cookie(resp) -> None:
    """Assert a sign-in was refused with the check's sentence and handed the browser no session"""
    assert resp.status_code == 403
    assert resp.json() == _REFUSED
    assert "refresh_token" not in resp.cookies, "no refresh cookie is set"
    assert "known_browser" not in resp.cookies, "the browser is not remembered for the address"


async def test_password_sign_in_the_check_refuses_answers_403_with_its_sentence_and_starts_no_session(client):
    """The owner gives the right password and reads the sentence, and the check was told which account asked"""
    signup = await _create_user(client)
    user_id = signup.json()["user"]["id"]
    asked = install_sign_in_check(refuse_everyone)
    assert await _session_count(user_id) == 1, "sign-up started one session"

    resp = await client.post("/auth/login", json=_SIGN_IN)

    _assert_refused_with_no_session_cookie(resp)
    assert asked == [SignInAttempt(user_id=uuid.UUID(user_id))]
    assert await _session_count(user_id) == 1, "the refused sign-in started no session"


async def test_password_sign_in_the_check_allows_starts_a_session(client):
    """The check's answer decides, not whether one is installed"""
    await _create_user(client)
    install_sign_in_check(allow_everyone)

    resp = await client.post("/auth/login", json=_SIGN_IN)

    assert resp.status_code == 200
    assert resp.json()["access_token"]


async def test_a_wrong_password_is_refused_as_before_without_asking_the_check(client):
    """Only someone who proves the account is theirs is ever shown the sentence"""
    await _create_user(client)
    asked = install_sign_in_check(refuse_everyone)

    resp = await client.post("/auth/login", json={**_SIGN_IN, "password": "wrong-password"})

    assert resp.status_code == 401
    assert asked == []


async def test_second_factor_sign_in_asks_the_check_only_after_the_code(client):
    """The password step returns the challenge without asking, and the correct code is then refused with the sentence"""
    _, secret, _ = await _enroll(client)
    asked = install_sign_in_check(refuse_everyone)

    challenge = await client.post("/auth/login", json=_SIGN_IN)
    assert challenge.status_code == 200
    assert challenge.json()["mfa_required"] is True
    assert asked == [], "the check is not asked before the second factor"

    resp = await client.post("/auth/2fa/verify", json={"mfa_token": challenge.json()["mfa_token"], "code": _fresh_totp_code(secret)})

    _assert_refused_with_no_session_cookie(resp)
    assert len(asked) == 1


async def test_passkey_sign_in_the_check_refuses_answers_403_with_its_sentence(client, monkeypatch):
    """A verified passkey is refused like a password"""
    signup = await _create_user(client)
    user_id = signup.json()["user"]["id"]
    credential_id = b"sign-in-credential"
    await _seed_passkey(user_id, credential_id)
    asked = install_sign_in_check(refuse_everyone)
    options = (await client.post("/auth/passkeys/authenticate/options")).json()

    # The assertion crypto is the library's responsibility, so only its verdict is stubbed
    monkeypatch.setattr(webauthn_service, "verify_authentication_response", lambda **_: SimpleNamespace(new_sign_count=1))
    resp = await client.post("/auth/passkeys/authenticate", json={"credential": _build_assertion(options["challenge"], credential_id, user_id)})

    _assert_refused_with_no_session_cookie(resp)
    assert asked == [SignInAttempt(user_id=uuid.UUID(user_id))]
    assert await _session_count(user_id) == 1


async def test_passkey_second_factor_the_check_refuses_answers_403_with_its_sentence(client, monkeypatch):
    """A passkey given as the second factor is refused after it is verified"""
    signup = await _create_user(client)
    user_id = signup.json()["user"]["id"]
    credential_id = b"second-factor-key"
    await _seed_passkey(user_id, credential_id)
    asked = install_sign_in_check(refuse_everyone)
    mfa_token = (await client.post("/auth/login", json=_SIGN_IN)).json()["mfa_token"]
    options = (await client.post("/auth/passkeys/mfa/options", json={"mfa_token": mfa_token})).json()

    monkeypatch.setattr(webauthn_service, "verify_authentication_response", lambda **_: SimpleNamespace(new_sign_count=1))
    resp = await client.post(
        "/auth/passkeys/mfa/verify",
        json={"mfa_token": mfa_token, "credential": _build_assertion(options["challenge"], credential_id, user_id)},
    )

    _assert_refused_with_no_session_cookie(resp)
    assert len(asked) == 1


@pytest.mark.parametrize("slug", ["test-idp", EXAMPLE_SLUG], ids=["settings provider", "provider added by code"])
async def test_provider_sign_up_and_sign_in_the_check_refuses_answer_403_with_its_sentence(client, provider_protocol, slug):
    """Each registered provider is asked: the sign-up keeps its new account but starts no session, and a later sign-in is refused too"""
    await _seed_currency()
    await (_seed_provider() if slug == "test-idp" else _seed_example_provider())
    provider_protocol["claims"] = _claims()
    asked = install_sign_in_check(refuse_everyone)

    signed_up = await _sign_up_through_provider(client, mailbox, slug)

    _assert_refused_with_no_session_cookie(signed_up)
    async with TestSession() as session:
        user = await session.scalar(select(User).where(User.email == _claims()["email"]))
    assert user is not None, "the account confirmed through the provider exists"
    assert asked == [SignInAttempt(user_id=user.id)]

    state = await _start_sign_in(client, slug)
    signed_in = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    _assert_refused_with_no_session_cookie(signed_in)
    assert await _session_count(str(user.id)) == 0


async def test_sign_up_confirmation_the_check_refuses_keeps_the_account_and_starts_no_session(client):
    """Confirming the emailed link creates the account, and the session it would start is refused"""
    await _seed_currency()
    install_sign_in_check(refuse_everyone)

    resp = await sign_up_confirmed(client, SIGNUP_PAYLOAD)

    _assert_refused_with_no_session_cookie(resp)
    async with TestSession() as session:
        user = await session.scalar(select(User).where(User.email == SIGNUP_PAYLOAD["email"]))
    assert user is not None, "the confirmed account exists"
    assert await _session_count(str(user.id)) == 0


async def test_a_sign_in_holds_no_open_transaction_while_the_check_waits(client):
    """A slow check keeps no pooled connection busy, even where the sign-in reads the user after committing"""
    await _seed_currency()
    open_transactions: list[int] = []

    async def count_open_transactions(user_id: uuid.UUID) -> None:
        # An open read of the users table holds a lock until its transaction ends, and every role can
        # see the locks, unlike other roles' session states
        async with TestSession() as session:
            open_transactions.append(
                await session.scalar(
                    text(
                        "SELECT count(*) FROM pg_locks JOIN pg_class ON pg_class.oid = pg_locks.relation "
                        "WHERE pg_class.relname = 'users' AND pg_locks.pid <> pg_backend_pid() "
                        "AND pg_locks.database = (SELECT oid FROM pg_database WHERE datname = current_database())"
                    )
                )
            )

    install_sign_in_check(count_open_transactions)

    resp = await sign_up_confirmed(client, SIGNUP_PAYLOAD)

    assert resp.status_code == 201
    assert open_transactions == [0]


async def test_native_exchange_the_check_refuses_leaves_the_code_and_the_web_session(client):
    """The app is refused before the code is spent, so the web session it came from carries on"""
    signup = await _create_user(client)
    verifier, challenge = _pkce_pair()
    code = (await _hand_off(client, signup.json()["access_token"], challenge))["code"]
    asked = install_sign_in_check(refuse_everyone)

    resp = await client.post("/auth/native/exchange", json={"code": code, "code_verifier": verifier})

    assert resp.status_code == 403
    assert resp.json() == _REFUSED
    assert asked == [SignInAttempt(user_id=uuid.UUID(signup.json()["user"]["id"]))]
    assert (await client.get("/auth/2fa/status", headers=_get_auth_header(signup))).status_code == 200, "the web session still works"

    install_sign_in_check(allow_everyone)
    exchanged = await client.post("/auth/native/exchange", json={"code": code, "code_verifier": verifier})
    assert exchanged.status_code == 200, "the code was left unspent"


async def test_native_exchange_with_a_check_that_fails_answers_500_and_leaves_the_code_unspent(client):
    """A fault in the check never lets the app in, and the code still works once the check answers"""
    signup = await _create_user(client)
    verifier, challenge = _pkce_pair()
    code = (await _hand_off(client, signup.json()["access_token"], challenge))["code"]
    install_sign_in_check(_raise)

    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as failing_client:
        failed = await failing_client.post("/auth/native/exchange", json={"code": code, "code_verifier": verifier})

    assert failed.status_code == 500
    install_sign_in_check(allow_everyone)
    exchanged = await client.post("/auth/native/exchange", json={"code": code, "code_verifier": verifier})
    assert exchanged.status_code == 200, "the code was left unspent"


async def test_native_exchange_asks_the_check_before_locking_the_web_session(client):
    """A slow check holds no lock, so the web session it came from stays free while the check waits"""
    signup = await _create_user(client)
    verifier, challenge = _pkce_pair()
    code = (await _hand_off(client, signup.json()["access_token"], challenge))["code"]
    session_id = await _only_session_id(signup.json()["user"]["id"])
    lockable: list[bool] = []

    async def try_locking_the_session(user_id: uuid.UUID) -> None:
        lockable.append(await _is_session_row_free(session_id))

    install_sign_in_check(try_locking_the_session)

    resp = await client.post("/auth/native/exchange", json={"code": code, "code_verifier": verifier})

    assert resp.status_code == 200
    assert lockable == [True]


async def _only_session_id(user_id: str) -> uuid.UUID:
    """Return the id of the account's one session"""
    async with TestSession() as session:
        return await session.scalar(select(AuthSession.id).where(AuthSession.user_id == uuid.UUID(user_id)))


async def _is_session_row_free(session_id: uuid.UUID) -> bool:
    """Return whether another connection could lock the session's row at once"""
    async with TestSession() as session:
        try:
            await session.execute(text("SELECT 1 FROM auth_sessions WHERE id = :id FOR UPDATE NOWAIT"), {"id": session_id})
        except Exception:
            return False
        return True


async def test_refresh_the_check_refuses_answers_403_and_stops_the_session_once_its_access_token_runs_out(client):
    """The refresh is refused with the sentence and its cookie removed, the access token keeps working, and the session ends with it"""
    signup = await _create_user(client)
    user_id = signup.json()["user"]["id"]
    auth = _get_auth_header(signup)
    refresh_cookie = signup.cookies["refresh_token"]
    asked = install_sign_in_check(refuse_everyone)

    resp = await client.post("/auth/refresh")

    assert resp.status_code == 403
    assert resp.json() == _REFUSED
    assert 'refresh_token=""' in resp.headers["set-cookie"], "the refresh cookie is removed"
    assert asked == [SignInAttempt(user_id=uuid.UUID(user_id))]
    assert (await client.get("/auth/2fa/status", headers=auth)).status_code == 200, "the access token already issued still works"

    async with TestSession() as session:
        session_expiry = await session.scalar(select(AuthSession.expires_at).where(AuthSession.user_id == uuid.UUID(user_id)))
        access_expiry = await session.scalar(
            select(AuthToken.expires_at).where(AuthToken.user_id == uuid.UUID(user_id), AuthToken.token_kind == AuthTokenKind.ACCESS)
        )
    assert session_expiry == access_expiry, "the session ends when its access token runs out"

    client.cookies.set("refresh_token", refresh_cookie)
    assert (await client.post("/auth/refresh")).status_code == 403, "a retry is asked again while the account is refused"

    install_sign_in_check(allow_everyone)
    client.cookies.set("refresh_token", refresh_cookie)
    retried = await client.post("/auth/refresh")
    assert retried.status_code == 401, "the refused session never renews, and says so rather than that another tab renewed it"
    assert retried.json() == {"detail": "Refresh token is not active"}


async def test_a_refused_refresh_ends_its_session_with_its_newest_access_token_and_leaves_the_others(client):
    """A session renewed before the refusal ends with its newest access token, and the account's other session renews once allowed"""
    signup = await _create_user(client)
    session_id = await _only_session_id(signup.json()["user"]["id"])
    renewed = await client.post("/auth/refresh")
    assert renewed.status_code == 200
    refused_cookie = renewed.cookies["refresh_token"]
    client.cookies.clear()
    other_cookie = (await client.post("/auth/login", json=_SIGN_IN)).cookies["refresh_token"]

    install_sign_in_check(refuse_everyone)
    client.cookies.clear()
    client.cookies.set("refresh_token", refused_cookie)
    assert (await client.post("/auth/refresh")).status_code == 403

    async with TestSession() as session:
        session_expiry = await session.scalar(select(AuthSession.expires_at).where(AuthSession.id == session_id))
        newest_access_expiry = await session.scalar(
            select(sa_func.max(AuthToken.expires_at)).where(AuthToken.session_id == session_id, AuthToken.token_kind == AuthTokenKind.ACCESS)
        )
    assert session_expiry == newest_access_expiry, "the session lasts as long as its newest access token"

    install_sign_in_check(allow_everyone)
    client.cookies.clear()
    client.cookies.set("refresh_token", other_cookie)
    assert (await client.post("/auth/refresh")).status_code == 200, "the account's other session still renews"


async def test_native_refresh_the_check_refuses_answers_403_and_never_renews_again(client):
    """The native app's refresh, with its token in the body, is refused the same way as the web app's"""
    await _create_user(client)
    client.cookies.clear()
    token = (await client.post("/auth/login", json=_SIGN_IN, headers=_NATIVE)).json()["refresh_token"]
    install_sign_in_check(refuse_everyone)

    resp = await client.post("/auth/refresh", json={"refresh_token": token}, headers=_NATIVE)

    assert resp.status_code == 403
    assert resp.json() == _REFUSED
    install_sign_in_check(allow_everyone)
    retried = await client.post("/auth/refresh", json={"refresh_token": token}, headers=_NATIVE)
    assert retried.status_code == 401


async def test_refresh_asks_the_check_before_locking_the_session(client):
    """A slow check holds no lock, so the person's other requests on the session never wait behind it"""
    signup = await _create_user(client)
    session_id = await _only_session_id(signup.json()["user"]["id"])
    lockable: list[bool] = []

    async def try_locking_the_session(user_id: uuid.UUID) -> None:
        lockable.append(await _is_session_row_free(session_id))

    install_sign_in_check(try_locking_the_session)

    resp = await client.post("/auth/refresh")

    assert resp.status_code == 200
    assert lockable == [True]


async def test_an_ordinary_request_does_not_ask_the_check(client):
    """Only sign-ins and refreshes ask, so a refusal takes hold once the access token runs out"""
    signup = await _create_user(client)
    asked = install_sign_in_check(refuse_everyone)

    resp = await client.get("/auth/2fa/status", headers=_get_auth_header(signup))

    assert resp.status_code == 200
    assert asked == []


async def _raise(user_id: uuid.UUID):
    raise RuntimeError(f"cannot reach the account service for {user_id} {SIGNUP_PAYLOAD['email']}")


async def _answer_text(user_id: uuid.UUID):
    return "no"


async def _answer_true(user_id: uuid.UUID):
    return True


async def _refuse_without_a_sentence(user_id: uuid.UUID):
    return Refusal("  ")


async def _take_too_long(user_id: uuid.UUID):
    await asyncio.sleep(1)
    return None


@pytest.mark.parametrize(
    "answer",
    [_raise, _take_too_long, _answer_text, _answer_true, _refuse_without_a_sentence],
    ids=["error", "timeout", "text", "true", "blank refusal"],
)
async def test_a_check_that_fails_fails_the_sign_in_and_refresh_as_a_server_fault_and_lets_no_one_in(client, monkeypatch, answer):
    """A broken or slow check never lets anyone in, and the session it could not renew still renews once the check answers"""
    signup = await _create_user(client)
    user_id = signup.json()["user"]["id"]
    sessions_before = await _session_count(user_id)
    monkeypatch.setattr(sign_in_check_hook, "SIGN_IN_CHECK_TIMEOUT_SECONDS", 0.05)
    install_sign_in_check(answer)

    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test", cookies=client.cookies) as failing_client:
        signed_in = await failing_client.post("/auth/login", json=_SIGN_IN)
        refreshed = await failing_client.post("/auth/refresh")

    assert signed_in.status_code == 500
    assert "set-cookie" not in signed_in.headers, "a failed sign-in hands the browser no session"
    assert refreshed.status_code == 500
    assert await _session_count(user_id) == sessions_before, "no session starts"
    install_sign_in_check(allow_everyone)
    assert (await client.post("/auth/refresh")).status_code == 200, "a fault does not end the session"
