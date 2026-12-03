"""A provider sign-up is confirmed by the emailed link and then through the provider, and every guard on that path"""

import uuid
from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import signup_check_hook
from app.account_creation_hook import AccountCreation
from app.config.registration import SIGNUP_DAILY_EMAIL_LIMIT
from app.encryption import decrypt, encrypt
from app.models.oidc import OidcAuthorizationRequest, OidcIdentity, OidcProvider
from app.models.user import User
from app.services.auth import oidc_login, registration, sign_in_providers, tokens
from app.services.auth.signup import INVALID_LINK_DETAIL
from app.services.auth.tokens import ProviderLink, SignupConfirmationClaims, create_signup_confirmation_token
from app.signup_check_hook import SignupAttempt, SignupKind
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _get_auth_header, _seed_currency, sign_up_confirmed
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    EXAMPLE_SLUG,
    PROFILE,
    _claims,
    _confirm_with_provider,
    _request_provider_sign_up,
    _seed_example_provider,
    _seed_provider,
    _sign_up_through_provider,
    _start_sign_in,
)
from tests.routes.support.signup_check_helpers import allow_every_address, install_signup_check

ADDRESS = "sso-user@example.com"


def _link_token(
    subject: str = "subject-1",
    slug: str = EXAMPLE_SLUG,
    email: str = ADDRESS,
    provider_link: bool = True,
    base_currency: str = PROFILE["base_currency"],
) -> str:
    """Return a confirmation token as the app would email it, with or without the provider identity it is for"""
    link = ProviderLink(provider_slug=slug, subject=subject) if provider_link else None
    return create_signup_confirmation_token(
        SignupConfirmationClaims(email, PROFILE["first_name"], PROFILE["last_name"], PROFILE["tz"], base_currency, link)
    )


@pytest.fixture
async def example(provider_protocol):
    """Seed the Example provider and the currency, and have it assert the routine claims"""
    await _seed_currency()
    provider_protocol["claims"] = _claims()
    return await _seed_example_provider()


async def _users() -> list[User]:
    """Return every account"""
    async with TestSession() as session:
        return list((await session.execute(select(User))).scalars())


async def _identities() -> list[OidcIdentity]:
    """Return every provider identity"""
    async with TestSession() as session:
        return list((await session.execute(select(OidcIdentity))).scalars())


async def test_a_link_for_the_provider_starts_a_roundtrip_that_keeps_the_token_encrypted(client, example):
    """The token is stored on the roundtrip, what the table holds is not the token, and the state says it is a sign-up"""
    token = _link_token()

    state = await _start_sign_in(client, EXAMPLE_SLUG, signup_token=token)

    async with TestSession() as session:
        row = (await session.execute(select(OidcAuthorizationRequest))).scalar_one()
        stored = (await session.execute(text("SELECT signup_token FROM oidc_authorization_requests"))).scalar_one()
    assert decrypt(row.signup_token) == token
    assert token not in stored
    assert state.startswith("signup."), "the callback page reads the marker to finish the return as a sign-in"


async def test_a_sign_in_with_no_link_keeps_no_token(client, example):
    """A plain sign-in carries no link, and its state no sign-up marker"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    async with TestSession() as session:
        assert (await session.execute(select(OidcAuthorizationRequest.signup_token))).scalar_one() is None
    assert not state.startswith("signup.")


async def test_a_sign_up_state_finishes_only_at_the_sign_in_callback_and_a_refusal_leaves_it_live(client, example):
    """A sign-up's state sent to the link callback, or stripped of its marker, matches no roundtrip and spends nothing"""
    signed_in = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "someone-else@example.com"})
    auth = _get_auth_header(signed_in)
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    state = await _start_sign_in(client, EXAMPLE_SLUG, signup_token=token)
    binding = client.cookies["oidc_login_binding"]

    as_link = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": state})
    unmarked = await client.post("/auth/oidc/callback", json={"code": "any", "state": state.removeprefix("signup.")})

    # A refused sign-in clears the binding cookie, so the browser that started the roundtrip is given it back
    client.cookies.set("oidc_login_binding", binding)
    signed_up = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    assert (as_link.status_code, as_link.json()["detail"]) == (401, "Single sign-on failed")
    assert (unmarked.status_code, unmarked.json()["detail"]) == (401, "Single sign-on failed")
    assert signed_up.status_code == 200
    (identity,) = await _identities()
    assert str(identity.user_id) == signed_up.json()["user"]["id"] != signed_in.json()["user"]["id"]
    assert sorted(user.email for user in await _users()) == sorted([ADDRESS, "someone-else@example.com"])


async def test_a_link_state_given_the_sign_up_marker_is_refused_at_the_sign_in_callback_and_stays_live(client, example):
    """Adding the marker to a link roundtrip's state matches no roundtrip, so the link still completes afterwards"""
    signed_in = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": ADDRESS})
    auth = _get_auth_header(signed_in)
    started = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/link", headers=auth, json={"password": SIGNUP_PAYLOAD["password"]})
    state = parse_qs(urlparse(started.json()["authorization_url"]).query)["state"][0]

    as_sign_up = await client.post("/auth/oidc/callback", json={"code": "any", "state": f"signup.{state}"})
    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": state})

    assert not state.startswith("signup.")
    assert (as_sign_up.status_code, as_sign_up.json()["detail"]) == (401, "Single sign-on failed")
    assert linked.status_code == 200
    (identity,) = await _identities()
    assert str(identity.user_id) == signed_in.json()["user"]["id"]


@pytest.mark.parametrize(
    "token_for",
    [
        pytest.param(lambda: _link_token(provider_link=False), id="a password sign-up's"),
        pytest.param(lambda: _link_token(slug="other-provider"), id="another provider's"),
        pytest.param(lambda: "not-a-token", id="not a token"),
    ],
)
async def test_a_link_that_is_not_for_this_provider_starts_nothing(client, example, token_for):
    """A password link, another provider's link or text that is no token is refused before any roundtrip is stored"""
    resp = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/authorize", json={"signup_token": token_for()})

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    async with TestSession() as session:
        assert (await session.execute(select(OidcAuthorizationRequest))).scalars().all() == []


async def test_an_expired_link_starts_nothing(client, example, monkeypatch):
    """A link past its expiry is refused like any other invalid one"""
    monkeypatch.setattr(tokens, "SIGNUP_CONFIRMATION_TOKEN_EXPIRE_SECONDS", -60)

    resp = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/authorize", json={"signup_token": _link_token()})

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL


async def test_a_link_for_a_provider_that_is_off_starts_nothing(client, example):
    """A provider turned off since the link was sent is unknown, whatever the link says"""
    async with TestSession() as session:
        await session.execute(update(OidcProvider).values(enabled=False))
        await session.commit()

    resp = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/authorize", json={"signup_token": _link_token()})

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Unknown sign-in provider"


async def test_the_returning_identity_the_link_names_gets_the_account_and_is_signed_in(client, example, account_creations):
    """The account has the link's profile and address, one provider identity and no password, and code built on the app hears of it"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 200
    (user,) = await _users()
    assert (user.email, user.first_name, user.last_name, user.tz, user.base_currency) == (ADDRESS, "Sso", "User", "America/Toronto", "CAD")
    (identity,) = await _identities()
    assert (identity.user_id, identity.subject, identity.email) == (user.id, "subject-1", ADDRESS)
    assert resp.json()["user"]["id"] == str(user.id)
    assert account_creations == [AccountCreation(user_id=user.id, email=ADDRESS)]


async def test_another_identity_of_the_provider_gets_no_account(client, example, provider_protocol):
    """A link is for one identity, so a different subject at the same provider is refused with the settled text"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims(sub="subject-2")

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 400
    assert resp.json()["detail"] == "This link is for another Example account. Please continue with the account you signed up with"
    assert await _users() == []
    assert await _identities() == []


async def test_a_link_spent_on_another_provider_roundtrip_gets_no_account(client, example):
    """A roundtrip whose stored link names another provider creates nothing, even when its subject matches"""
    await _seed_provider()
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    state = await _start_sign_in(client, EXAMPLE_SLUG, signup_token=token)
    async with TestSession() as session:
        await session.execute(update(OidcAuthorizationRequest).values(signup_token=encrypt(_link_token(slug="test-idp"))))
        await session.commit()

    resp = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    assert await _users() == []


async def test_a_spent_link_signs_the_linked_identity_in_as_usual(client, example, account_creations):
    """Opening a link again once its identity is linked is an ordinary sign-in and creates nothing more"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    first = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    again = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert first.status_code == again.status_code == 200
    assert again.json()["user"]["id"] == first.json()["user"]["id"]
    assert len(await _users()) == 1
    assert len(await _identities()) == 1
    assert account_creations == [AccountCreation(user_id=uuid.UUID(first.json()["user"]["id"]), email=ADDRESS)]


async def test_a_link_for_a_closed_instance_creates_no_account(client, example, monkeypatch, account_creations):
    """A link sent while registration was open outlives a change of setting only as far as signing in"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    monkeypatch.setattr(registration, "REGISTRATION_ENABLED", False)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Registration is closed on this instance"
    assert await _users() == []
    assert account_creations == []


async def test_an_address_registered_since_the_link_was_sent_gets_no_second_account(client, example, account_creations):
    """Someone who registered the address meanwhile keeps it, and the link answers as an invalid one"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": ADDRESS})

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    (registered,) = await _users()
    assert await _identities() == []
    # The account made by the password sign-up is the only one announced
    assert account_creations == [AccountCreation(user_id=registered.id, email=ADDRESS)]


async def test_an_address_registered_in_the_instant_before_the_insert_is_a_refusal_not_an_error(
    client, example, monkeypatch, account_creations
):
    """When the lookup misses an account created in parallel, the unique index turns the race into the same refusal"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": ADDRESS})

    async def miss(db, email):
        """Report the address as free, as a lookup that ran before the parallel account committed"""

    monkeypatch.setattr(oidc_login, "find_user_id_by_email", miss)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    (registered,) = await _users()
    # The refused insert is not announced, only the account that won the race
    assert account_creations == [AccountCreation(user_id=registered.id, email=ADDRESS)]


async def test_a_provider_address_that_differs_from_the_links_gets_no_account(client, example, provider_protocol):
    """The link proved one mailbox, so an identity that now asserts another address is refused"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims(email="someone-else@example.com")

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "The identity provider's email address must match the email address you signed up with"
    assert await _users() == []


async def test_the_links_address_in_other_capitals_is_the_same_mailbox_and_gets_the_account(
    client, example, provider_protocol, account_creations
):
    """Addresses compare as the accounts do, so a provider that now capitalises the address still finishes the sign-up"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims(email="SSO-User@Example.COM")

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 200
    (user,) = await _users()
    assert user.email == ADDRESS
    # Code built on the app is told the address as stored, not as the provider spelled it
    assert account_creations == [AccountCreation(user_id=user.id, email=ADDRESS)]


async def test_the_links_address_with_another_accented_capital_is_another_mailbox_and_gets_no_account(client, example, provider_protocol):
    """Only A to Z fold, as the accounts compare, so an internationalised address with É for é is refused"""
    provider_protocol["claims"] = _claims(email="émile@münchen.de")
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims(email="Émile@MÜNCHEN.de")

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "The identity provider's email address must match the email address you signed up with"
    assert await _users() == []


@pytest.mark.parametrize(
    "email",
    [None, "sso-user\x07@example.com", f"{'a' * 243}@example.com"],
    ids=["no address", "a control character", "longer than an address column"],
)
async def test_a_returning_identity_with_no_storable_address_gets_no_account(client, example, provider_protocol, email):
    """The link's sign-in needs an address it can compare and store, as every other provider sign-in does"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = {key: value for key, value in _claims(email=email).items() if value is not None}

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Identity provider did not supply an email address"
    assert await _users() == []


async def test_an_unverified_address_gets_its_account_through_the_link_with_verification_relaxed(
    client, example, provider_protocol, monkeypatch
):
    """With the policy relaxed the opened link is the proof of the mailbox, so the provider's flag does not stop the account"""
    monkeypatch.setattr(oidc_login, "OIDC_REQUIRE_VERIFIED_EMAIL", False)
    provider_protocol["claims"] = _claims(email_verified=False)
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 200
    (user,) = await _users()
    assert user.email == ADDRESS


async def test_a_link_that_expires_between_its_start_and_the_providers_return_gets_no_account(client, example, monkeypatch):
    """The link is checked again when the provider answers, so one that ran out at the provider creates nothing"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    state = await _start_sign_in(client, EXAMPLE_SLUG, signup_token=token)
    monkeypatch.setattr(tokens, "SIGNUP_CONFIRMATION_TOKEN_EXPIRE_SECONDS", -60)
    async with TestSession() as session:
        await session.execute(update(OidcAuthorizationRequest).values(signup_token=encrypt(_link_token())))
        await session.commit()

    resp = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    assert await _users() == []


async def test_a_link_whose_currency_is_gone_gets_no_account(client, example):
    """The base currency the link carries must still exist when the account is created"""
    state = await _start_sign_in(client, EXAMPLE_SLUG, signup_token=_link_token(base_currency="ZZZ"))

    resp = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Invalid currency code"
    assert await _users() == []


async def test_an_address_the_provider_no_longer_verifies_gets_no_account_under_strict_verification(client, example, provider_protocol):
    """Strict verification is applied again when the link is used, since the provider's claim can change"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims(email_verified=False)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Identity provider did not verify the email address"
    assert await _users() == []


async def test_the_sign_up_check_refusing_when_the_link_is_used_creates_no_account(client, example, monkeypatch, account_creations):
    """The installed sign-up check is asked again, so a refusal after the link was sent stops the account"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)

    async def refuse(attempt: signup_check_hook.SignupAttempt) -> bool:
        return False

    monkeypatch.setattr(signup_check_hook, "_check", refuse)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Registration is closed on this instance"
    assert await _users() == []
    assert account_creations == []


async def test_a_database_refusal_at_commit_announces_no_account(client, example, monkeypatch, account_creations):
    """The announcement follows the commit, so a refusal that comes only when the rows are committed announces nothing"""
    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    commit = AsyncSession.commit
    refusals = 0

    async def refuse_the_identity(self: AsyncSession) -> None:
        """Refuse the commit that would save the new account's provider identity, as a constraint checked at commit would"""
        nonlocal refusals
        if any(isinstance(row, OidcIdentity) for row in self.new):
            refusals += 1
            raise IntegrityError("commit", {}, Exception("refused"))
        await commit(self)

    monkeypatch.setattr(AsyncSession, "commit", refuse_the_identity)

    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert refusals == 1
    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    assert await _users() == []
    assert account_creations == []


async def test_the_sign_up_check_is_told_the_provider_kind_and_slug_at_each_step(client, example, monkeypatch):
    """The first sign-in, the profile form and the link's sign-in each tell the check the provider kind and its slug"""
    asked = install_signup_check(monkeypatch, allow_every_address)

    token = await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)
    resp = await _confirm_with_provider(client, token, EXAMPLE_SLUG)

    assert resp.status_code == 200
    assert asked == [SignupAttempt(email=ADDRESS, kind=SignupKind.PROVIDER, provider=EXAMPLE_SLUG)] * 3


async def test_a_password_link_never_sets_a_password_for_a_provider_account(client, example):
    """The password sign-up's confirmation refuses a link that names a provider identity"""
    resp = await client.post("/auth/signup/confirm", json={"token": _link_token(), "new_password": "NewSecurePass123!"})

    assert resp.status_code == 400
    assert resp.json()["detail"] == INVALID_LINK_DETAIL
    assert await _users() == []


async def test_a_refusal_that_comes_after_the_profile_form_sends_no_link_and_answers_alike(client, example, monkeypatch):
    """Asked when the profile form is submitted, a check that now refuses gets 204 and no email"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()

    async def refuse(attempt: signup_check_hook.SignupAttempt) -> bool:
        return False

    monkeypatch.setattr(signup_check_hook, "_check", refuse)

    resp = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **PROFILE})

    assert resp.status_code == 204
    assert mailbox.sent_to(ADDRESS) == []


async def test_a_provider_turned_off_before_the_profile_form_is_submitted_sends_no_link(client, example):
    """The provider must still be on when the link is asked for"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()
    async with TestSession() as session:
        await session.execute(update(OidcProvider).values(enabled=False))
        await session.commit()

    resp = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **PROFILE})

    assert resp.status_code == 401
    assert resp.json()["detail"] == "Single sign-on failed"
    assert mailbox.sent_to(ADDRESS) == []


async def test_a_provider_this_process_no_longer_registers_sends_no_link(client, example, monkeypatch):
    """A row whose definition is gone is unknown, so the link is not asked for through it even while the row is on"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()
    monkeypatch.setattr(sign_in_providers, "_added", {})

    resp = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **PROFILE})

    assert resp.status_code == 401
    assert resp.json()["detail"] == "Single sign-on failed"
    assert mailbox.sent_to(ADDRESS) == []


async def test_a_profile_with_a_currency_the_app_does_not_have_sends_no_link(client, example):
    """The base currency is checked when the link is asked for, so a link never carries one that would fail later"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()

    resp = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **PROFILE, "base_currency": "ZZZ"})

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Invalid currency code"
    assert mailbox.sent_to(ADDRESS) == []


async def test_the_links_asked_for_one_address_are_capped_for_the_day(client, example):
    """A provider sign-up shares the password sign-up's cap, so repeated requests cannot drain the mail quota"""
    for _ in range(SIGNUP_DAILY_EMAIL_LIMIT + 2):
        state = await _start_sign_in(client, EXAMPLE_SLUG)
        onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()
        sent = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **PROFILE})
        assert sent.status_code == 204

    assert len(mailbox.sent_to(ADDRESS)) == SIGNUP_DAILY_EMAIL_LIMIT


async def test_the_link_is_emailed_with_the_providers_name(client, example):
    """The emailed link tells the person which provider the account is signed in to with"""
    await _request_provider_sign_up(client, mailbox, EXAMPLE_SLUG)

    (email,) = mailbox.sent_to(ADDRESS)
    assert "sign in to with Example" in email.message.text_body
    assert "sign in to with Example" in email.message.html_body
    assert "choose a password" not in email.message.text_body


async def test_a_completed_sign_up_leaves_the_sign_in_through_a_provider_working(client, example):
    """The account's one way in is the provider, so signing in through it again reaches the same account"""
    first = await _sign_up_through_provider(client, mailbox, EXAMPLE_SLUG)
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    again = await client.post("/auth/oidc/callback", json={"code": "any", "state": state})

    assert again.status_code == 200
    assert again.json()["user"]["id"] == first.json()["user"]["id"]
