"""The organisation a provider's token places a user in is stored with the identity on each path that creates one"""

from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import select

from app.models.oidc import OidcIdentity
from app.services.auth import oidc_login
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _get_auth_header, _seed_currency, sign_up_confirmed
from tests.routes.support.oidc_helpers import EXAMPLE_SLUG, _claims, _seed_example_provider, _start_sign_in

_PROFILE = {"first_name": "Sso", "tz": "America/Toronto", "base_currency": "CAD"}


async def _stored_organisation() -> str | None:
    """Return the organisation kept with the one identity"""
    async with TestSession() as session:
        return (await session.execute(select(OidcIdentity))).scalar_one().organisation_id


async def _sign_up(client) -> None:
    """Sign in through the Example provider as a new user and complete the profile form"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "c", "state": state})).json()
    created = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **_PROFILE})
    assert created.status_code == 201


@pytest.mark.parametrize(
    ("claims", "expected"),
    [({"org": "example.test"}, "example.test"), ({}, None), ({"org": 7}, None)],
    ids=["named", "none", "not text"],
)
async def test_signing_up_through_a_provider_keeps_the_organisation_its_token_names(client, provider_protocol, claims, expected):
    """A first sign-in's identity carries the organisation claim of the token, or none when it has none"""
    await _seed_currency()
    await _seed_example_provider(organisation_claim="org")
    provider_protocol["claims"] = _claims(**claims)

    await _sign_up(client)

    assert await _stored_organisation() == expected


async def test_signing_up_through_a_provider_that_names_no_claim_keeps_no_organisation(client, provider_protocol):
    """A token's claims are not read for an organisation unless the provider names the claim"""
    await _seed_currency()
    await _seed_example_provider()
    provider_protocol["claims"] = _claims(org="example.test")

    await _sign_up(client)

    assert await _stored_organisation() is None


async def test_an_organisation_in_userinfo_is_never_kept(client, provider_protocol, monkeypatch):
    """Userinfo fills in a missing email, but only the signed token can place a user in an organisation"""
    await _seed_currency()
    await _seed_example_provider(organisation_claim="org")
    provider_protocol["claims"] = {key: value for key, value in _claims().items() if key != "email"}

    async def userinfo(metadata, access_token, expected_subject):
        """Serve an email and an organisation the token itself lacks"""
        return {"email": "sso-user@example.com", "email_verified": True, "org": "example.test"}

    monkeypatch.setattr(oidc_login, "fetch_userinfo", userinfo)

    await _sign_up(client)

    assert await _stored_organisation() is None


async def test_linking_a_provider_keeps_the_organisation_its_token_names(client, provider_protocol):
    """A linked identity carries the organisation claim of the token that linked it"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    auth = _get_auth_header(signup)
    await _seed_example_provider(organisation_claim="org")
    provider_protocol["claims"] = _claims(org="example.test")
    begun = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/link", headers=auth, json={"password": SIGNUP_PAYLOAD["password"]})
    state = parse_qs(urlparse(begun.json()["authorization_url"]).query)["state"][0]

    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "c", "state": state})

    assert linked.status_code == 200
    assert await _stored_organisation() == "example.test"
