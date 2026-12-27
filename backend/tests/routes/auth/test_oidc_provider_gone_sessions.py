"""A session that signed in through a provider ends once that provider can no longer sign anyone in

These tests catch a session outliving its provider, a session ended when its account still has a password,
a passkey, a working link or any way in recorded for it, and a rotated saved copy key that stays put. Each
signs in through the callback, restarts the server with the provider changed as startup does, and then uses
the session's access token and refresh
"""

from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import delete, func, select, update

import app.services.auth.webauthn as webauthn_service
from app.models.auth import WebauthnCredential
from app.models.auth_session import AuthSession
from tests.conftest import TestSession
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _assert_session_works,
    _get_auth_header,
    _hand_off,
    _pkce_pair,
    _refresh_session,
    _saved_copy_key,
    _seed_currency,
    _start_link,
    sign_up_confirmed,
)
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    ISSUER,
    _claims,
    _restart_with_provider,
    _seed_provider,
    _sign_up_through_provider,
    _start_sign_in,
)
from tests.routes.support.passkey_helpers import _build_assertion, _seed_passkey

# The provider the install stops offering, beside the default one the other tests use
GONE_SLUG = "gone-idp"

# The issuer the default provider moves to
NEW_ISSUER = "https://new-idp.test"


def _session_of(resp) -> tuple[dict, str]:
    """Return the auth header and refresh cookie of the session a sign-in response started"""
    return _get_auth_header(resp), resp.cookies["refresh_token"]


async def _sign_in_through(client, provider_protocol, slug: str = GONE_SLUG) -> tuple[dict, str]:
    """Sign in through a linked provider and return the session it started"""
    provider_protocol["claims"] = _claims()
    resp = await client.post("/auth/oidc/callback", json={"code": "any", "state": await _start_sign_in(client, slug)})
    assert resp.status_code == 200, resp.text
    return _session_of(resp)


async def _provider_only_account(client, provider_protocol, slug: str = GONE_SLUG):
    """Sign up through a provider, so the account has no password, and return the response that started its session"""
    await _seed_currency()
    await _seed_provider(slug=slug)
    provider_protocol["claims"] = _claims()
    resp = await _sign_up_through_provider(client, mailbox, slug)
    assert resp.status_code == 200, resp.text
    return resp


async def _password_account_linked_to_provider(client, provider_protocol, slug: str = GONE_SLUG):
    """Return a password session and a provider session of an account that has both, and its saved copy key number"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    password = _session_of(signup)
    await _seed_provider(slug=slug)
    provider_protocol["claims"] = _claims()
    linked = await client.post(
        "/auth/oidc/link/callback", headers=password[0], json={"code": "any", "state": await _start_link(client, password[0], slug)}
    )
    assert linked.status_code == 200, linked.text
    return password, await _sign_in_through(client, provider_protocol, slug), _saved_copy_key(signup)[1]


async def _forget_how_sessions_signed_in() -> None:
    """Give every session the mark sessions from before the sign-in was recorded carry"""
    async with TestSession() as session:
        await session.execute(update(AuthSession).values(oidc_identity_id=None, is_sign_in_recorded=False))
        await session.commit()


async def _assert_session_ended(client, session: tuple[dict, str]) -> None:
    """Assert a session is refused at its access token and at refresh"""
    assert (await client.get("/auth/2fa/status", headers=session[0])).status_code == 401, "the access token is refused"
    assert (await _refresh_session(client, session[1])).status_code == 401, "the session cannot refresh"


async def test_sessions_through_a_removed_provider_end_and_the_password_session_stays(client, provider_protocol, monkeypatch):
    """The account's password session keeps working and its saved copy key moves on, as after any forced sign-out"""
    password, provider, key_version = await _password_account_linked_to_provider(client, provider_protocol)
    await _assert_session_works(client, password)
    await _assert_session_works(client, provider)

    await _restart_with_provider(monkeypatch, ISSUER)

    await _assert_session_ended(client, provider)
    renewed = await _refresh_session(client, password[1])
    assert renewed.status_code == 200, "the password session still refreshes"
    assert _saved_copy_key(renewed)[1] == key_version + 1, "the saved copy key moved on"


async def test_a_pending_email_change_ends_with_the_sessions_through_a_removed_provider(client, provider_protocol, monkeypatch):
    """The start that ends the sessions, with no one signed in, also stops the emailed link of the account's pending change"""
    password, _, _ = await _password_account_linked_to_provider(client, provider_protocol)
    step_up = {"password": SIGNUP_PAYLOAD["password"]}
    asked = await client.post("/auth/email/change", headers=password[0], json={"new_email": "moved@example.com", "step_up": step_up})
    assert asked.status_code == 204, asked.text

    await _restart_with_provider(monkeypatch, ISSUER)

    refused = await client.post("/auth/email/change/confirm", json={"token": mailbox.confirmation_token("moved@example.com")})
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Invalid or expired confirmation link"


async def test_sessions_through_a_provider_that_stays_on_keep_working(client, provider_protocol, monkeypatch):
    """A restart that keeps the provider, with a rotated secret, ends nothing and leaves the saved copy key"""
    password, provider, key_version = await _password_account_linked_to_provider(client, provider_protocol)
    await _assert_session_works(client, provider)

    await _restart_with_provider(monkeypatch, ISSUER, also=(GONE_SLUG,), client_secret="rotated-secret")

    assert (await _refresh_session(client, provider[1])).status_code == 200
    renewed = await _refresh_session(client, password[1])
    assert renewed.status_code == 200
    assert _saved_copy_key(renewed)[1] == key_version


async def test_sessions_end_when_the_providers_issuer_changes(client, provider_protocol, monkeypatch):
    """The link was made under the old issuer, so it can't sign in and the session through it ends"""
    await _seed_currency()
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    session = _session_of(await _sign_up_through_provider(client, mailbox))
    await _assert_session_works(client, session)

    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    await _assert_session_ended(client, session)


async def test_a_passkey_session_stays_when_its_account_is_left_with_only_a_removed_provider(client, provider_protocol, monkeypatch):
    """A session recorded as signed in without a link is never judged by the provider, whatever its account later loses"""
    signup = await _provider_only_account(client, provider_protocol)
    user_id = signup.json()["user"]["id"]
    provider = _session_of(signup)
    credential_id = b"passkey-session-credential"
    await _seed_passkey(user_id, credential_id)
    options = (await client.post("/auth/passkeys/authenticate/options")).json()
    monkeypatch.setattr(webauthn_service, "verify_authentication_response", lambda **_: SimpleNamespace(new_sign_count=1))
    signed_in = await client.post(
        "/auth/passkeys/authenticate", json={"credential": _build_assertion(options["challenge"], credential_id, user_id)}
    )
    assert signed_in.status_code == 200, signed_in.text
    passkey = _session_of(signed_in)
    async with TestSession() as session:
        await session.execute(delete(WebauthnCredential))
        await session.commit()
    await _assert_session_works(client, provider)
    await _assert_session_works(client, passkey)

    await _restart_with_provider(monkeypatch, ISSUER)

    await _assert_session_ended(client, provider)
    assert (await _refresh_session(client, passkey[1])).status_code == 200


@pytest.mark.parametrize(
    ("has_password", "passkey", "provider_stays", "is_ended"),
    [
        pytest.param(False, None, False, True, id="only-a-provider-that-is-gone"),
        pytest.param(True, None, False, False, id="a-password-remains"),
        pytest.param(False, "confirmed", False, False, id="a-confirmed-passkey-remains"),
        pytest.param(False, "staged", False, True, id="only-an-unconfirmed-passkey-remains"),
        pytest.param(False, None, True, False, id="the-provider-stays-on"),
    ],
)
async def test_a_session_from_before_sign_ins_were_recorded_ends_only_when_its_account_has_no_way_in_left(
    client, provider_protocol, monkeypatch, has_password, passkey, provider_stays, is_ended
):
    """Such a session can't say how it signed in, so it ends only when no way in but a gone provider is left"""
    if has_password:
        password, provider, _ = await _password_account_linked_to_provider(client, provider_protocol)
        sessions = [password, provider]
    else:
        signup = await _provider_only_account(client, provider_protocol)
        sessions = [_session_of(signup)]
        if passkey is not None:
            await _seed_passkey(signup.json()["user"]["id"], b"remaining-passkey")
            if passkey == "staged":
                async with TestSession() as db:
                    await db.execute(update(WebauthnCredential).values(confirmed_at=None))
                    await db.commit()
    await _forget_how_sessions_signed_in()
    for session in sessions:
        await _assert_session_works(client, session)

    await _restart_with_provider(monkeypatch, ISSUER, also=(GONE_SLUG,) if provider_stays else ())

    for session in sessions:
        if is_ended:
            await _assert_session_ended(client, session)
        else:
            assert (await _refresh_session(client, session[1])).status_code == 200


async def test_a_session_that_already_expired_is_left_alone_and_moves_no_key(client, provider_protocol, monkeypatch):
    """An expired session through a gone provider is the scheduled cleanup's, so it rotates no one's saved copy key"""
    password, _, key_version = await _password_account_linked_to_provider(client, provider_protocol)
    async with TestSession() as db:
        await db.execute(
            update(AuthSession).where(AuthSession.oidc_identity_id.is_not(None)).values(expires_at=func.now() - timedelta(hours=1))
        )
        await db.commit()

    await _restart_with_provider(monkeypatch, ISSUER)

    async with TestSession() as db:
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 2, "the expired session is not deleted here"
    renewed = await _refresh_session(client, password[1])
    assert renewed.status_code == 200
    assert _saved_copy_key(renewed)[1] == key_version, "no key moved on"


async def test_an_expired_session_from_before_sign_ins_were_recorded_is_left_alone(client, provider_protocol, monkeypatch):
    """Even with no way in left, an expired session with no record is the scheduled cleanup's and is not deleted here"""
    await _provider_only_account(client, provider_protocol)
    await _forget_how_sessions_signed_in()
    async with TestSession() as db:
        await db.execute(update(AuthSession).values(expires_at=func.now() - timedelta(hours=1)))
        await db.commit()

    await _restart_with_provider(monkeypatch, ISSUER)

    async with TestSession() as db:
        assert await db.scalar(select(func.count()).select_from(AuthSession)) == 1, "the expired session is not deleted here"


@pytest.mark.parametrize("is_recorded", [True, False], ids=["recorded", "from-before-sign-ins-were-recorded"])
async def test_the_app_session_ends_with_the_web_session_it_continues(client, provider_protocol, monkeypatch, is_recorded):
    """The app's session starts from a web session handed over, so a provider that goes ends it as it ends the web one"""
    web = _session_of(await _provider_only_account(client, provider_protocol))
    if not is_recorded:
        await _forget_how_sessions_signed_in()
    verifier, challenge = _pkce_pair()
    client.cookies.clear()
    client.cookies.set("refresh_token", web[1])
    query = await _hand_off(client, web[0]["Authorization"].removeprefix("Bearer "), challenge)
    client.cookies.clear()
    exchanged = await client.post("/auth/native/exchange", json={"code": query["code"], "code_verifier": verifier})
    assert exchanged.status_code == 200, exchanged.text
    app_session = (_get_auth_header(exchanged), exchanged.json()["refresh_token"])
    await _assert_session_works(client, app_session)

    await _restart_with_provider(monkeypatch, ISSUER)

    assert (await client.get("/auth/2fa/status", headers=app_session[0])).status_code == 401


async def test_removing_the_link_a_session_signed_in_through_keeps_that_session(client, provider_protocol, monkeypatch):
    """The person removed the link on purpose, so that session stays signed in, now and after the provider is gone too"""
    password, provider, _ = await _password_account_linked_to_provider(client, provider_protocol)
    identities = (await client.get("/auth/oidc/identities", headers=provider[0])).json()["identities"]
    assert len(identities) == 1

    removed = await client.post(
        f"/auth/oidc/identities/{identities[0]['id']}/remove", headers=provider[0], json={"password": SIGNUP_PAYLOAD["password"]}
    )
    assert removed.status_code == 204, removed.text

    await _restart_with_provider(monkeypatch, ISSUER)

    await _assert_session_works(client, provider)
    assert (await _refresh_session(client, provider[1])).status_code == 200
    assert (await _refresh_session(client, password[1])).status_code == 401, "the account's other sessions ended with the removal"
