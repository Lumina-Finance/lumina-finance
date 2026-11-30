"""Unlink check tests: code built on the app may refuse unlinking a sign-in provider, on top of the app's own rule

These tests catch an unlink that ignores the check's refusal, a check asked in place of the rule that an
account keeps a way to sign in, a failing check that lets the unlink through, a check's error text
reaching the log, a check asked while a transaction holds locks, and the app's rule applied only before the check
"""

import asyncio
import logging
import uuid
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import delete, select, text

from app import unlink_check_hook
from app.allowance_hook import Refusal
from app.models.oidc import OidcIdentity, OidcProvider
from app.unlink_check_hook import ProviderUnlink, UnlinkCheckFailedError, find_unlink_refusal
from tests.conftest import TestSession
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _assert_other_sessions_kept,
    _get_auth_header,
    _seed_currency,
    _sign_in_again,
    _start_link,
    sign_up_confirmed,
)
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    EXAMPLE_ISSUER,
    EXAMPLE_SLUG,
    _claims,
    _seed_example_provider,
    _seed_provider,
    _sign_up_through_provider,
)

# A neutral sentence standing in for whatever an installed check says
REASON = "This provider can't be removed from this account"


def _install_check(monkeypatch, answer) -> list[ProviderUnlink]:
    """Install a check for this test alone that records each unlink it is asked about and returns answer(unlink)"""
    asked: list[ProviderUnlink] = []

    async def check(unlink: ProviderUnlink):
        asked.append(unlink)
        return await answer(unlink)

    monkeypatch.setattr(unlink_check_hook, "_check", check)
    return asked


async def _refuse(unlink: ProviderUnlink) -> Refusal:
    return Refusal(reason=REASON)


async def _allow(unlink: ProviderUnlink) -> None:
    return None


async def _password_account_with_link(client, provider_protocol) -> tuple[dict, str, str]:
    """Return the auth header, user id and linked identity id of a password account linked to the test provider"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    auth = _get_auth_header(signup)
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": await _start_link(client, auth)})
    assert linked.status_code == 200
    return auth, signup.json()["user"]["id"], linked.json()["id"]


async def _remove(client, auth, identity_id: str):
    return await client.post(f"/auth/oidc/identities/{identity_id}/remove", headers=auth, json={"password": SIGNUP_PAYLOAD["password"]})


async def _identity_count() -> int:
    async with TestSession() as session:
        return len((await session.execute(select(OidcIdentity))).scalars().all())


async def test_unlink_with_no_check_installed_works_as_before(client, provider_protocol):
    """With nothing installed, the unlink removes the link"""
    auth, _, identity_id = await _password_account_with_link(client, provider_protocol)

    resp = await _remove(client, auth, identity_id)

    assert resp.status_code == 204
    assert await _identity_count() == 0


async def test_unlink_the_check_refuses_answers_its_reason_and_changes_nothing(client, provider_protocol, monkeypatch):
    """The refusal's sentence comes back as it is, the link stays, and no other session is signed out"""
    auth, user_id, identity_id = await _password_account_with_link(client, provider_protocol)
    caller = (auth, client.cookies["refresh_token"])
    other = await _sign_in_again(client, email=_claims()["email"])
    asked = _install_check(monkeypatch, _refuse)

    resp = await _remove(client, auth, identity_id)

    assert resp.status_code == 403
    assert resp.json()["detail"] == REASON
    assert asked == [ProviderUnlink(user_id=uuid.UUID(user_id), provider="test-idp")]
    assert await _identity_count() == 1
    await _assert_other_sessions_kept(client, caller, other)


async def test_unlink_the_check_allows_removes_the_link(client, provider_protocol, monkeypatch):
    """The check's answer decides, not whether one is installed"""
    auth, _, identity_id = await _password_account_with_link(client, provider_protocol)
    _install_check(monkeypatch, _allow)

    resp = await _remove(client, auth, identity_id)

    assert resp.status_code == 204
    assert await _identity_count() == 0


async def test_the_last_way_to_sign_in_is_still_refused_before_the_check_is_asked(client, provider_protocol, monkeypatch):
    """The app's own rule answers first, so the check adds to it and never stands in for it"""
    await _seed_currency()
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    auth = _get_auth_header(await _sign_up_through_provider(client, mailbox))
    reauth = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})
    state = parse_qs(urlsplit(reauth.json()["authorization_url"]).query)["state"][0]
    assert (await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "any", "state": state})).status_code == 204
    async with TestSession() as session:
        identity_id = (await session.execute(select(OidcIdentity.id))).scalar_one()
    asked = _install_check(monkeypatch, _allow)

    resp = await client.post(f"/auth/oidc/identities/{identity_id}/remove", headers=auth)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Set a password before removing the only way to sign in"
    assert asked == []
    assert await _identity_count() == 1


@pytest.mark.parametrize(
    ("identity", "password", "status_code"),
    [("own", "Wrong-password-1", 401), ("missing", SIGNUP_PAYLOAD["password"], 404)],
    ids=["failed step-up", "not the user's"],
)
async def test_the_check_is_never_asked_for_an_unlink_the_app_refuses_first(
    client, provider_protocol, monkeypatch, identity, password, status_code
):
    """A refusal's sentence reaches only someone who proved who they are, about a link of their own"""
    auth, _, identity_id = await _password_account_with_link(client, provider_protocol)
    asked = _install_check(monkeypatch, _refuse)
    target = identity_id if identity == "own" else str(uuid.uuid4())

    resp = await client.post(f"/auth/oidc/identities/{target}/remove", headers=auth, json={"password": password})

    assert resp.status_code == status_code
    assert asked == []
    assert await _identity_count() == 1


async def _raise(unlink: ProviderUnlink):
    raise RuntimeError(f"lookup failed for {unlink.user_id}")


async def _take_too_long(unlink: ProviderUnlink) -> None:
    await asyncio.sleep(1)


async def _answer_text(unlink: ProviderUnlink) -> str:
    return "no"


@pytest.mark.parametrize(("answer", "logged"), [(_raise, "RuntimeError"), (_take_too_long, "TimeoutError")], ids=["error", "too-slow"])
async def test_unlink_a_failing_check_refuses_and_logs_only_the_kind_of_failure(client, provider_protocol, monkeypatch, caplog, answer, logged):
    """A check that raises or doesn't answer in time leaves the link, and its error text never reaches the log"""
    auth, user_id, identity_id = await _password_account_with_link(client, provider_protocol)
    monkeypatch.setattr(unlink_check_hook, "UNLINK_CHECK_TIMEOUT_SECONDS", 0.05)
    _install_check(monkeypatch, answer)

    # The test client raises what the server would answer as a 500
    with caplog.at_level(logging.WARNING, logger=unlink_check_hook.__name__), pytest.raises(UnlinkCheckFailedError):
        await _remove(client, auth, identity_id)

    assert await _identity_count() == 1
    assert logged in caplog.text
    assert user_id not in caplog.text


@pytest.mark.parametrize("answer", [_raise, _answer_text], ids=["error", "wrong answer"])
async def test_a_failing_check_raises_an_error_that_carries_nothing_from_the_check(monkeypatch, answer):
    """The server's own error log prints the error's cause, so the error carries none that could quote an address"""
    _install_check(monkeypatch, answer)

    with pytest.raises(UnlinkCheckFailedError) as raised:
        await find_unlink_refusal(ProviderUnlink(user_id=uuid.uuid4(), provider="test-idp"))

    assert raised.value.__cause__ is None
    assert raised.value.__suppress_context__ or raised.value.__context__ is None
    assert str(raised.value) == ""


async def test_the_check_is_asked_with_no_transaction_open(client, provider_protocol, monkeypatch):
    """A slow check keeps no pooled connection busy and holds no lock on the account's rows while it waits"""
    auth, _, identity_id = await _password_account_with_link(client, provider_protocol)
    open_locks: list[int] = []

    async def count_locks_held_by_others(unlink: ProviderUnlink) -> None:
        # A read holds its table lock until its transaction ends, and every role can see the locks
        async with TestSession() as session:
            open_locks.append(
                await session.scalar(
                    text(
                        "SELECT count(*) FROM pg_locks JOIN pg_class ON pg_class.oid = pg_locks.relation "
                        "WHERE pg_class.relname IN ('users', 'oidc_identities', 'auth_sessions') AND pg_locks.pid <> pg_backend_pid() "
                        # Only the modes a read, a row lock and a write take, so a background vacuum's lock is not counted
                        "AND pg_locks.mode IN ('AccessShareLock', 'RowShareLock', 'RowExclusiveLock') "
                        "AND pg_locks.database = (SELECT oid FROM pg_database WHERE datname = current_database())"
                    )
                )
            )

    _install_check(monkeypatch, count_locks_held_by_others)

    resp = await _remove(client, auth, identity_id)

    assert resp.status_code == 204
    assert open_locks == [0]


async def test_a_way_in_that_goes_while_the_check_waits_still_stops_the_unlink(client, provider_protocol, monkeypatch):
    """The app's rule is applied again after the check answers, so removing the account's other working link meanwhile can't strand it"""
    await _seed_currency()
    await _seed_provider()
    await _seed_example_provider()
    provider_protocol["claims"] = _claims()
    signup = await _sign_up_through_provider(client, mailbox)
    auth = _get_auth_header(signup)
    async with TestSession() as session:
        [own] = (await session.execute(select(OidcIdentity))).scalars().all()
        other = OidcIdentity(
            user_id=own.user_id,
            provider_id=(await session.execute(select(OidcProvider.id).where(OidcProvider.slug == EXAMPLE_SLUG))).scalar_one(),
            issuer=EXAMPLE_ISSUER,
            subject="other-subject",
            email=own.email,
        )
        session.add(other)
        await session.commit()
        own_id, other_id = own.id, other.id

    async def remove_the_other_link(unlink: ProviderUnlink) -> None:
        async with TestSession() as session:
            await session.execute(delete(OidcIdentity).where(OidcIdentity.id == other_id))
            await session.commit()

    _install_check(monkeypatch, remove_the_other_link)
    reauth = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})
    state = parse_qs(urlsplit(reauth.json()["authorization_url"]).query)["state"][0]
    assert (await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "any", "state": state})).status_code == 204

    resp = await client.post(f"/auth/oidc/identities/{own_id}/remove", headers=auth)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Set a password before removing the only way to sign in"
    assert await _identity_count() == 1
