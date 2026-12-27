"""A session signed in through a provider that checks access daily ends once the provider withdraws that access

These tests catch a withdrawn person staying signed in, a session ended when the provider couldn't be asked or
still grants access, a password session asked about a provider, a provider asked more than once a day or while
the session row is held, and a provider refresh token lost on the way to a new session or kept after its link
goes. Each signs in through the callback, changes what the provider answers, ages the last check past a day and
renews the session
"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError

from app import unlink_check_hook
from app.allowance_hook import Refusal
from app.encryption import decrypt
from app.models.auth_session import AuthSession
from app.models.oidc import OidcIdentity, OidcProvider
from app.models.user import User
from app.services.auth import provider_access
from app.services.auth.oidc_client import ProviderGrantAnswer, ProviderGrantCheck
from tests.conftest import TestSession
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _get_auth_header,
    _hand_off,
    _pkce_pair,
    _refresh_session,
    _seed_currency,
    _start_link,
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
from tests.routes.support.passkey_helpers import _seed_passkey

WITHDRAWN_DETAIL = "You've been signed out. Example no longer gives you access to this account"

GRANTED = ProviderGrantCheck(ProviderGrantAnswer.GRANTED)
WITHDRAWN = ProviderGrantCheck(ProviderGrantAnswer.WITHDRAWN)
UNKNOWN = ProviderGrantCheck(ProviderGrantAnswer.UNKNOWN)


@pytest.fixture
def provider_answers(monkeypatch):
    """Answer the daily check from a list, recording each refresh token asked with and whether anything was held then

    A test can hold the answer back: set hold, wait for entered, and set release when the answer may come. It can
    also set during_ask to run something while the provider is being asked, as another renewal would
    """
    stub = SimpleNamespace(
        answers=[],
        asked=[],
        held_while_asked=[],
        delay_seconds=0.0,
        hold=False,
        entered=asyncio.Event(),
        release=asyncio.Event(),
        during_ask=None,
    )

    async def fake_metadata(issuer):
        """Serve a discovery document with a token endpoint"""
        return {"issuer": issuer, "token_endpoint": f"{issuer}/token"}

    async def fake_check(metadata, client_id, client_secret, refresh_token):
        """Record the question, note any session row held or transaction left open, and give the next answer"""
        stub.asked.append(refresh_token)
        async with TestSession() as session:
            open_transactions = await session.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'"
                )
            )
            try:
                await session.execute(select(AuthSession.id).with_for_update(nowait=True))
                is_row_held = False
            except DBAPIError:
                is_row_held = True
            await session.rollback()
        stub.held_while_asked.append(is_row_held or open_transactions > 0)
        stub.entered.set()
        if stub.hold:
            await stub.release.wait()
        if stub.during_ask is not None:
            await stub.during_ask()
        await asyncio.sleep(stub.delay_seconds)
        return stub.answers.pop(0) if stub.answers else GRANTED

    monkeypatch.setattr(provider_access, "get_provider_metadata", fake_metadata)
    monkeypatch.setattr(provider_access, "check_provider_grant", fake_check)
    return stub


def _session_of(resp) -> tuple[dict, str]:
    """Return the auth header and refresh cookie of the session a sign-in response started"""
    return _get_auth_header(resp), resp.cookies["refresh_token"]


def _token_response(refresh_token: str) -> dict:
    """Return a provider token response that hands over a refresh token"""
    return {"id_token": "signed", "access_token": "at", "refresh_token": refresh_token}


async def _provider_session(client, provider_protocol, *, checks_access_daily: bool = True, hands_over_token: bool = True) -> tuple[dict, str]:
    """Sign up through the Example provider, which hands over a refresh token unless told not to, and return the session it started"""
    await _seed_currency()
    await _seed_example_provider(checks_access_daily=checks_access_daily)
    provider_protocol["claims"] = _claims()
    provider_protocol["token_response"] = _token_response("provider-rt-1")
    if not hands_over_token:
        del provider_protocol["token_response"]["refresh_token"]
    resp = await _sign_up_through_provider(client, mailbox, EXAMPLE_SLUG)
    assert resp.status_code == 200, resp.text
    return _session_of(resp)


async def _signed_in_user_id() -> uuid.UUID:
    """Return the user the test's sessions belong to"""
    async with TestSession() as db:
        return (await db.scalars(select(AuthSession.user_id).distinct())).one()


async def _stored_grants() -> list[tuple[str | None, datetime | None]]:
    """Return each session's provider refresh token, decrypted, and last check time, oldest session first"""
    async with TestSession() as session:
        rows = (
            await session.execute(select(AuthSession.provider_refresh_token, AuthSession.provider_checked_at).order_by(AuthSession.created_at))
        ).all()
    return [(decrypt(token) if token is not None else None, checked_at) for token, checked_at in rows]


async def _password_account_with_provider_sessions(client, provider_protocol, count: int) -> tuple[tuple[dict, str], list]:
    """Sign up with a password, link the Example provider, and return the password session and count sign-ins through the provider"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    password_session = _session_of(signup)
    await _seed_example_provider(checks_access_daily=True)
    provider_protocol["claims"] = _claims()
    linked = await client.post(
        "/auth/oidc/link/callback",
        headers=password_session[0],
        json={"code": "any", "state": await _start_link(client, password_session[0], EXAMPLE_SLUG)},
    )
    assert linked.status_code == 200, linked.text
    provider_protocol["token_response"] = _token_response("provider-rt-1")
    through_provider = []
    for _ in range(count):
        signed_in = await client.post("/auth/oidc/callback", json={"code": "any", "state": await _start_sign_in(client, EXAMPLE_SLUG)})
        assert signed_in.status_code == 200, signed_in.text
        through_provider.append(signed_in)
    return password_session, through_provider


async def _link_other_provider(user_id: uuid.UUID) -> None:
    """Link the account to a second provider that can sign in"""
    other = await _seed_provider("other-idp")
    async with TestSession() as session:
        session.add(OidcIdentity(user_id=user_id, provider_id=other.id, issuer=other.issuer, subject="other-subject", email=_claims()["email"]))
        await session.commit()


async def _linked_slugs() -> list[str]:
    """Return the slug of the provider behind each link that is left"""
    async with TestSession() as session:
        return list((await session.scalars(select(OidcProvider.slug).join(OidcIdentity, OidcIdentity.provider_id == OidcProvider.id))).all())


async def _age_last_check() -> None:
    """Move every session's last provider check to just over a day ago, so the next renewal asks"""
    async with TestSession() as session:
        await session.execute(
            update(AuthSession)
            .where(AuthSession.provider_checked_at.is_not(None))
            .values(provider_checked_at=datetime.now(UTC) - provider_access.PROVIDER_ACCESS_CHECK_INTERVAL - timedelta(minutes=1))
        )
        await session.commit()


async def _renew(client, cookie: str) -> str:
    """Renew a session, assert it renewed, and return its new refresh cookie"""
    resp = await _refresh_session(client, cookie)
    assert resp.status_code == 200, resp.text
    return resp.cookies["refresh_token"]


async def test_a_withdrawn_persons_profile_is_deleted_as_their_own_request_would_delete_it(
    client, provider_protocol, provider_answers, profile_deletions
):
    """Example 1, with no deletion wait set: the renewal is refused with the sentence and the profile goes at once"""
    session = await _provider_session(client, provider_protocol)
    user_id = await _signed_in_user_id()
    assert [token for token, _ in await _stored_grants()] == ["provider-rt-1"], "the sign-up link's sign-in keeps the token"
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]
    emails_before = len(mailbox.sent)

    refused = await _refresh_session(client, session[1])

    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL
    assert 'refresh_token=""' in refused.headers["set-cookie"], "the refresh cookie is removed"
    assert provider_answers.asked == ["provider-rt-1"]
    assert provider_answers.held_while_asked == [False], "the provider is asked with no session row held and no transaction open"
    assert [deletion.user_id for deletion in profile_deletions] == [user_id], "the profile is deleted"
    assert mailbox.sent[emails_before:] == [], "a deletion with no wait sends no email, as the person's own does"
    again = await _refresh_session(client, session[1])
    assert again.status_code == 401


async def test_a_withdrawn_persons_profile_waits_the_deletion_wait_as_their_own_request_would(
    client, provider_protocol, provider_answers, profile_deletion_wait, profile_deletions
):
    """Example 1, with a deletion wait set: the profile is marked with its due time, every session ends and the date is emailed"""
    profile_deletion_wait(timedelta(days=7))
    session = await _provider_session(client, provider_protocol)
    user_id = await _signed_in_user_id()
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]
    emails_before = len(mailbox.sent)
    asked_at = datetime.now(UTC)

    refused = await _refresh_session(client, session[1])

    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL
    async with TestSession() as db:
        user = await db.get(User, user_id)
        sessions_left = await db.scalar(select(func.count()).select_from(AuthSession).where(AuthSession.user_id == user_id))
    assert user is not None and user.deletion_requested_at >= asked_at, "the profile is marked"
    assert user.deletion_due_at == user.deletion_requested_at + timedelta(days=7), "it waits the deletion wait"
    assert sessions_left == 0, "every session ends"
    assert profile_deletions == [], "nothing is deleted yet"
    assert [email.message.subject.startswith("Your profile will be deleted on") for email in mailbox.sent[emails_before:]] == [True]


async def test_a_person_the_provider_still_grants_renews_and_keeps_any_new_token(client, provider_protocol, provider_answers):
    """Example 2: the session renews, a rotated token replaces the stored one, an answer without one keeps it, and checks wait a day"""
    await _provider_session(client, provider_protocol)
    provider_protocol["token_response"] = _token_response("provider-rt-returning")
    signed_in = await client.post("/auth/oidc/callback", json={"code": "any", "state": await _start_sign_in(client, EXAMPLE_SLUG)})
    assert signed_in.status_code == 200, signed_in.text
    await _age_last_check()
    provider_answers.answers = [ProviderGrantCheck(ProviderGrantAnswer.GRANTED, "provider-rt-rotated")]
    asked_at = datetime.now(UTC)

    cookie = await _renew(client, signed_in.cookies["refresh_token"])

    assert provider_answers.asked == ["provider-rt-returning"], "a returning sign-in keeps its own token"
    token, checked_at = (await _stored_grants())[1]
    assert token == "provider-rt-rotated", "the rotated token replaces the stored one"
    assert checked_at >= asked_at, "the check counts as done now"
    cookie = await _renew(client, cookie)
    assert provider_answers.asked == ["provider-rt-returning"], "the provider isn't asked again within the day"

    await _age_last_check()
    await _renew(client, cookie)
    assert provider_answers.asked[-1] == "provider-rt-rotated", "the rotated token is the one asked with next"
    assert (await _stored_grants())[1][0] == "provider-rt-rotated", "an answer without a new token keeps the stored one"


async def test_a_password_session_on_the_same_account_is_never_asked_about_the_provider(client, provider_protocol, provider_answers):
    """Example 3: the provider has withdrawn access, and the account's password session renews without the provider being asked"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    password_session = _session_of(signup)
    await _seed_example_provider(checks_access_daily=True)
    provider_protocol["claims"] = _claims()
    provider_protocol["token_response"] = _token_response("provider-rt-1")
    linked = await client.post(
        "/auth/oidc/link/callback",
        headers=password_session[0],
        json={"code": "any", "state": await _start_link(client, password_session[0], EXAMPLE_SLUG)},
    )
    assert linked.status_code == 200, linked.text
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    await _renew(client, password_session[1])

    assert provider_answers.asked == []
    assert [token for token, _ in await _stored_grants()] == [None], "linking keeps no refresh token"


@pytest.mark.parametrize("unlink_check", ["none installed", "refusing"])
async def test_an_account_with_a_password_loses_only_the_withdrawn_link_and_its_sessions(
    client, provider_protocol, provider_answers, profile_deletions, monkeypatch, unlink_check
):
    """Example 5: the link and the sessions through it go, the password session and the profile stay, and an unlink check is never asked"""
    unlink_checks_asked = []
    if unlink_check == "refusing":

        async def refuse(unlink):
            """Refuse every unlink, as code built on the app may"""
            unlink_checks_asked.append(unlink)
            return Refusal(reason="This provider can't be removed from this account")

        monkeypatch.setattr(unlink_check_hook, "_check", refuse)
    password_session, [through_provider, other_device_through_provider] = await _password_account_with_provider_sessions(
        client, provider_protocol, 2
    )
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    refused = await _refresh_session(client, through_provider.cookies["refresh_token"])

    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL
    links = await client.get("/auth/oidc/identities", headers=password_session[0])
    assert links.status_code == 200, links.text
    assert links.json()["identities"] == [], "the withdrawn link is removed"
    assert (await client.get("/auth/2fa/status", headers=_get_auth_header(other_device_through_provider))).status_code == 401, (
        "another session through the provider ends"
    )
    await _renew(client, password_session[1])
    assert profile_deletions == [], "the profile stays"
    assert unlink_checks_asked == [], "the provider already withdrew the access, so the unlink check isn't asked"


async def test_a_withdrawn_link_ends_the_accounts_pending_email_change(client, provider_protocol, provider_answers):
    """Whoever lost their access through the provider can't move the account to their own address with a link they already have"""
    password_session, [through_provider] = await _password_account_with_provider_sessions(client, provider_protocol, 1)
    step_up = {"password": SIGNUP_PAYLOAD["password"]}
    asked = await client.post("/auth/email/change", headers=password_session[0], json={"new_email": "moved@example.com", "step_up": step_up})
    assert asked.status_code == 204, asked.text
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    assert (await _refresh_session(client, through_provider.cookies["refresh_token"])).status_code == 403

    refused = await client.post("/auth/email/change/confirm", json={"token": mailbox.confirmation_token("moved@example.com")})
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Invalid or expired confirmation link"


@pytest.mark.parametrize("way_in", ["password", "passkey", "another link"])
async def test_an_account_with_another_way_in_keeps_its_profile_when_its_provider_withdraws(
    client, provider_protocol, provider_answers, profile_deletion_wait, profile_deletions, way_in
):
    """A password, a confirmed passkey or another link that can sign in keeps the profile, and only the withdrawn link goes"""
    profile_deletion_wait(timedelta(days=7))
    if way_in == "password":
        _, [through_provider] = await _password_account_with_provider_sessions(client, provider_protocol, 1)
        session = _session_of(through_provider)
    else:
        session = await _provider_session(client, provider_protocol)
        user_id = await _signed_in_user_id()
        if way_in == "passkey":
            await _seed_passkey(str(user_id), b"seeded-credential")
        else:
            await _link_other_provider(user_id)
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    refused = await _refresh_session(client, session[1])

    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL
    assert await _linked_slugs() == (["other-idp"] if way_in == "another link" else []), "only the withdrawn link goes"
    async with TestSession() as db:
        user = (await db.scalars(select(User))).one()
    assert user.deletion_requested_at is None, "the profile isn't marked for deletion"
    assert profile_deletions == []


async def test_a_profile_already_marked_for_deletion_keeps_its_times_when_its_provider_withdraws(
    client, provider_protocol, provider_answers, profile_deletion_wait, profile_deletions
):
    """A second withdrawal pushing the due time back would let a profile outlive the wait its owner was told"""
    profile_deletion_wait(timedelta(days=7))
    session = await _provider_session(client, provider_protocol)
    user_id = await _signed_in_user_id()
    requested_at = datetime.now(UTC) - timedelta(days=2)
    due_at = requested_at + timedelta(days=7)
    async with TestSession() as db:
        await db.execute(update(User).where(User.id == user_id).values(deletion_requested_at=requested_at, deletion_due_at=due_at))
        await db.commit()
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]
    emails_before = len(mailbox.sent)

    refused = await _refresh_session(client, session[1])

    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL
    async with TestSession() as db:
        user = await db.get(User, user_id)
    assert (user.deletion_requested_at, user.deletion_due_at) == (requested_at, due_at), "both times are unchanged"
    assert profile_deletions == []
    assert mailbox.sent[emails_before:] == [], "no second email announces a date"


async def test_a_marked_profile_with_another_way_in_still_loses_the_withdrawn_link(
    client, provider_protocol, provider_answers, profile_deletion_wait, profile_deletions
):
    """The person may cancel the deletion, and the link the provider withdrew must not come back with the profile"""
    profile_deletion_wait(timedelta(days=7))
    session = await _provider_session(client, provider_protocol)
    user_id = await _signed_in_user_id()
    await _seed_passkey(str(user_id), b"seeded-credential")
    requested_at = datetime.now(UTC) - timedelta(days=2)
    due_at = requested_at + timedelta(days=7)
    async with TestSession() as db:
        await db.execute(update(User).where(User.id == user_id).values(deletion_requested_at=requested_at, deletion_due_at=due_at))
        await db.commit()
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    refused = await _refresh_session(client, session[1])

    assert refused.status_code == 403
    assert await _linked_slugs() == [], "the withdrawn link goes"
    async with TestSession() as db:
        user = await db.get(User, user_id)
    assert (user.deletion_requested_at, user.deletion_due_at) == (requested_at, due_at), "both times are unchanged"
    assert profile_deletions == []


@pytest.mark.parametrize("cause", ["unknown answer", "slow answer"])
async def test_a_provider_that_cant_be_asked_leaves_the_person_signed_in_and_is_asked_next_renewal(
    client, provider_protocol, provider_answers, monkeypatch, cause
):
    """Example 4: the renewal goes through, and the next renewal asks again rather than waiting a day"""
    session = await _provider_session(client, provider_protocol)
    await _age_last_check()
    if cause == "slow answer":
        monkeypatch.setattr(provider_access, "PROVIDER_ACCESS_CHECK_TIMEOUT_SECONDS", 0.2)
        provider_answers.delay_seconds = 5.0
        provider_answers.answers = [WITHDRAWN]
    else:
        provider_answers.answers = [UNKNOWN]

    cookie = await _renew(client, session[1])

    assert provider_answers.asked == ["provider-rt-1"]
    provider_answers.delay_seconds = 0.0
    provider_answers.answers = [GRANTED]
    await _renew(client, cookie)
    assert provider_answers.asked == ["provider-rt-1", "provider-rt-1"], "the next renewal asks again"


async def test_a_provider_that_doesnt_check_access_keeps_no_token_and_is_never_asked(client, provider_protocol, provider_answers):
    """A provider not set to check access daily hands over a refresh token that the session never stores or uses"""
    session = await _provider_session(client, provider_protocol, checks_access_daily=False)
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    await _renew(client, session[1])

    assert provider_answers.asked == []
    assert await _stored_grants() == [(None, None)]


async def test_two_renewals_at_once_ask_the_provider_once(client, provider_protocol, provider_answers):
    """Two pages renewing together past the day ask the provider once between them"""
    session = await _provider_session(client, provider_protocol)
    await _age_last_check()
    provider_answers.hold = True
    first = asyncio.create_task(_refresh_session(client, session[1]))
    await provider_answers.entered.wait()

    second = await _refresh_session(client, session[1])
    provider_answers.release.set()
    first = await first

    assert second.status_code == 200, "the renewal that finds the check claimed goes through without asking"
    # The second renewal rotated the token the first presented. The first gets 401 when the rotation grace has
    # passed for it, so it may legitimately fail, and the person's page then renews with the new token
    assert first.status_code in (200, 401)
    assert provider_answers.asked == ["provider-rt-1"], "the provider is asked once between them"


async def test_an_answer_of_unknown_doesnt_undo_a_check_another_renewal_claimed_meanwhile(client, provider_protocol, provider_answers):
    """Putting back the old check time over a newer renewal's claim would have the provider asked again at once"""
    session = await _provider_session(client, provider_protocol)
    await _age_last_check()
    other_claim = datetime.now(UTC) + timedelta(seconds=30)

    async def another_renewal_claims() -> None:
        """Move the session's check time as another renewal's claim would"""
        async with TestSession() as db:
            await db.execute(update(AuthSession).values(provider_checked_at=other_claim))
            await db.commit()

    provider_answers.during_ask = another_renewal_claims
    provider_answers.answers = [UNKNOWN]

    await _renew(client, session[1])

    assert provider_answers.asked == ["provider-rt-1"]
    assert (await _stored_grants())[0][1] == other_claim, "the other renewal's claim stands"


@pytest.mark.parametrize(
    ("cause", "expected_status"), [("no refresh token", 200), ("provider switched off", 200), ("session no longer live", 401)]
)
async def test_a_session_the_check_doesnt_apply_to_is_never_asked_about_the_provider(
    client, provider_protocol, provider_answers, cause, expected_status
):
    """The provider has withdrawn access, yet it isn't asked for a sign-in with no token, a link that can't sign in or a dead session"""
    session = await _provider_session(client, provider_protocol, hands_over_token=cause != "no refresh token")
    async with TestSession() as db:
        if cause == "provider switched off":
            await db.execute(update(OidcProvider).values(enabled=False))
        elif cause == "session no longer live":
            await db.execute(update(AuthSession).values(expires_at=datetime.now(UTC) - timedelta(minutes=1)))
        await db.commit()
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]

    resp = await _refresh_session(client, session[1])

    assert resp.status_code == expected_status, resp.text
    assert provider_answers.asked == []


async def test_the_app_session_takes_over_the_provider_token_of_the_web_session_it_replaces(client, provider_protocol, provider_answers):
    """A web sign-in handed to the app moves its provider refresh token and check time to the app's session"""
    web = await _provider_session(client, provider_protocol)
    (_, checked_at_sign_in) = (await _stored_grants())[0]
    verifier, challenge = _pkce_pair()
    client.cookies.clear()
    client.cookies.set("refresh_token", web[1])
    query = await _hand_off(client, web[0]["Authorization"].removeprefix("Bearer "), challenge)
    client.cookies.clear()
    exchanged = await client.post("/auth/native/exchange", json={"code": query["code"], "code_verifier": verifier})
    assert exchanged.status_code == 200, exchanged.text

    assert await _stored_grants() == [("provider-rt-1", checked_at_sign_in)], "the one session left holds the token and its check time"
    await _age_last_check()
    provider_answers.answers = [WITHDRAWN]
    refused = await client.post("/auth/refresh", json={"refresh_token": exchanged.json()["refresh_token"]})
    assert refused.status_code == 403
    assert refused.json()["detail"] == WITHDRAWN_DETAIL


async def test_removing_the_link_drops_the_token_of_the_session_that_removed_it(client, provider_protocol, provider_answers):
    """The session that removed its own provider stays signed in, holds no token for that provider and isn't asked again"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    password_session = _session_of(signup)
    await _seed_example_provider(checks_access_daily=True)
    provider_protocol["claims"] = _claims()
    linked = await client.post(
        "/auth/oidc/link/callback",
        headers=password_session[0],
        json={"code": "any", "state": await _start_link(client, password_session[0], EXAMPLE_SLUG)},
    )
    assert linked.status_code == 200, linked.text
    provider_protocol["token_response"] = _token_response("provider-rt-1")
    signed_in = await client.post("/auth/oidc/callback", json={"code": "any", "state": await _start_sign_in(client, EXAMPLE_SLUG)})
    provider_session = _session_of(signed_in)

    removed = await client.post(
        f"/auth/oidc/identities/{linked.json()['id']}/remove", headers=provider_session[0], json={"password": SIGNUP_PAYLOAD["password"]}
    )

    assert removed.status_code == 204, removed.text
    assert await _stored_grants() == [(None, None)], "the session left holds no provider token"
    await _age_last_check()
    await _renew(client, provider_session[1])
    assert provider_answers.asked == []
