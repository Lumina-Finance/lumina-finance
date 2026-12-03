"""Shared provider sign-in test support: the protocol client replaced at the sign-in service seam"""

from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import update

from app.config.oidc import SignInProvider
from app.encryption import encrypt
from app.models.auth_session import AuthSession
from app.models.oidc import OidcProvider
from app.services.auth import oidc_login, sign_in_providers
from app.services.auth.oidc_providers import sync_oidc_providers
from app.services.auth.sign_in_providers import add_sign_in_provider
from tests.conftest import TestSession

ISSUER = "https://idp.test"
CLIENT_ID = "client-123"

# A made-up provider for the tests of what code built on the app can add
EXAMPLE_SLUG = "example"
EXAMPLE_DISPLAY_NAME = "Example"
EXAMPLE_ISSUER = "https://id.example.test"

_METADATA = {
    "issuer": ISSUER,
    "authorization_endpoint": f"{ISSUER}/authorize",
    "token_endpoint": f"{ISSUER}/token",
    "jwks_uri": f"{ISSUER}/jwks",
}


@pytest.fixture(autouse=True)
def empty_sign_in_registry(monkeypatch):
    """Start each test with no provider registered and the registry open to additions"""
    monkeypatch.setattr(sign_in_providers, "OIDC_PROVIDER_CONFIGS", [])
    monkeypatch.setattr(sign_in_providers, "_added", {})
    monkeypatch.setattr(sign_in_providers, "_logos", {})
    monkeypatch.setattr(sign_in_providers, "_is_sealed", False)


def register_provider(slug: str = "test-idp", issuer: str = ISSUER, **overrides) -> SignInProvider:
    """Add a provider with the fields the stored test rows carry, and return it"""
    provider = SignInProvider(
        **{
            "slug": slug,
            "display_name": "Test IdP",
            "issuer": issuer,
            "client_id": CLIENT_ID,
            "client_secret": "secret-abc",
            **overrides,
        }
    )
    add_sign_in_provider(provider)
    return provider


def register_example_provider(**overrides) -> SignInProvider:
    """Add the made-up Example provider, and return it"""
    return register_provider(
        **{"slug": EXAMPLE_SLUG, "issuer": EXAMPLE_ISSUER, "display_name": EXAMPLE_DISPLAY_NAME, **overrides},
    )


@pytest.fixture
def provider_protocol(monkeypatch):
    """Mock the protocol client at the sign-in service seam and expose the claims to return

    The exchanges the service made are recorded in order, so a test can check what each token request was sent,
    and so are the issuers whose discovery documents were read, so a test can check which issuer a token was
    verified against
    """
    stub = {"claims": {}, "token_response": {"id_token": "signed", "access_token": "at"}, "exchanges": [], "discovered": []}

    async def fake_metadata(issuer):
        """Record the issuer and serve the static discovery document"""
        stub["discovered"].append(issuer)
        return _METADATA

    async def fake_exchange(metadata, client_id, client_secret, code, code_verifier, redirect_uri):
        """Accept any code, record what was sent and hand back the stub token response"""
        stub["exchanges"].append({"client_id": client_id, "client_secret": client_secret, "code": code, "redirect_uri": redirect_uri})
        return stub["token_response"]

    async def fake_verify(id_token, metadata, client_id, expected_nonce, max_age=None):
        """Return the stub claims as if the ID token verified"""
        return stub["claims"]

    async def fake_userinfo(metadata, access_token, expected_subject):
        """Return no additional claims"""
        return {}

    monkeypatch.setattr(oidc_login, "get_provider_metadata", fake_metadata)
    monkeypatch.setattr(oidc_login, "exchange_authorization_code", fake_exchange)
    monkeypatch.setattr(oidc_login, "verify_provider_id_token", fake_verify)
    monkeypatch.setattr(oidc_login, "fetch_userinfo", fake_userinfo)
    return stub


async def _seed_provider(slug: str = "test-idp", enabled: bool = True, *, registered: bool = True) -> OidcProvider:
    """Insert a provider row the routes can resolve, with the provider registered in this process unless told not to"""
    # Providers must differ in issuer to be registered together, so only the default slug has the shared one
    issuer = ISSUER if slug == "test-idp" else f"https://{slug}.test"
    if enabled and registered:
        register_provider(slug, issuer)
    provider = OidcProvider(
        slug=slug,
        display_name="Test IdP",
        issuer=issuer,
        client_id=CLIENT_ID,
        client_secret_encrypted=encrypt("secret-abc"),
        scopes="openid email profile",
        enabled=enabled,
    )
    return await _store(provider)


async def _seed_example_provider(**overrides) -> OidcProvider:
    """Register the Example provider with any overrides and insert the row seeding would store for it"""
    definition = register_example_provider(**overrides)
    secret = definition.client_secret
    provider = OidcProvider(
        slug=definition.slug,
        display_name=definition.display_name,
        issuer=definition.issuer,
        client_id=definition.client_id,
        client_secret_encrypted=None if callable(secret) else encrypt(secret),
        scopes=definition.scopes,
        enabled=True,
    )
    return await _store(provider)


async def _restart_with_provider(monkeypatch, issuer: str, *, also: tuple[str, ...] = (), **overrides) -> None:
    """Stand in for a restart whose settings give the default provider the issuer and fields, seeding its row as startup does

    The registry is emptied first, so the process holds only the new definitions, as a restarted one would: the
    default provider and each slug in also, under the issuer _seed_provider gives that slug. A stored provider
    the restart doesn't register is disabled, as startup does
    """
    monkeypatch.setattr(sign_in_providers, "_added", {})
    monkeypatch.setattr(sign_in_providers, "_is_sealed", False)
    register_provider("test-idp", issuer, **overrides)
    for slug in also:
        register_provider(slug, f"https://{slug}.test")
    async with TestSession() as session:
        await sync_oidc_providers(session, sign_in_providers.seal_sign_in_providers())


async def _keep_sessions_through_a_restart() -> None:
    """Record every session as signed in without a link, so a restart that changes its provider doesn't end it

    A restart ends a session whose link can no longer sign in, so a test of what an account may still do after
    its provider changed needs a session the restart leaves, as a passkey session is
    """
    async with TestSession() as session:
        await session.execute(update(AuthSession).values(oidc_identity_id=None))
        await session.commit()


async def _store(provider: OidcProvider) -> OidcProvider:
    """Insert a provider row and return it as stored"""
    async with TestSession() as session:
        session.add(provider)
        await session.commit()
        await session.refresh(provider)
    return provider


async def _start_sign_in(client, slug: str = "test-idp", signup_token: str | None = None) -> str:
    """Begin a sign-in, from an emailed sign-up link when it has one, and return the state the provider would echo back"""
    resp = await client.post(f"/auth/oidc/{slug}/authorize", json={"signup_token": signup_token} if signup_token else None)
    assert resp.status_code == 200
    params = parse_qs(urlparse(resp.json()["authorization_url"]).query)
    return params["state"][0]


PROFILE = {"first_name": "Sso", "last_name": "User", "tz": "America/Toronto", "base_currency": "CAD"}


async def _request_provider_sign_up(client, mailbox, slug: str = "test-idp", profile: dict | None = None) -> str:
    """Run a first-time sign-in, fill the profile form and return the token of the link that was emailed

    The provider claims are the ones the caller set on the protocol stub
    """
    state = await _start_sign_in(client, slug)
    onboarding = (await client.post("/auth/oidc/callback", json={"code": "any", "state": state})).json()
    assert onboarding["onboarding_required"] is True
    sent = await client.post("/auth/oidc/signup", json={"onboarding_token": onboarding["onboarding_token"], **(profile or PROFILE)})
    assert sent.status_code == 204
    return mailbox.confirmation_token(onboarding["email"])


async def _confirm_with_provider(client, token: str, slug: str = "test-idp"):
    """Open the emailed link and sign in with the provider, returning the callback response"""
    state = await _start_sign_in(client, slug, signup_token=token)
    return await client.post("/auth/oidc/callback", json={"code": "any", "state": state})


async def _sign_up_through_provider(client, mailbox, slug: str = "test-idp", profile: dict | None = None):
    """Take a first-time provider sign-in through the profile form and the emailed link, returning the final callback response"""
    token = await _request_provider_sign_up(client, mailbox, slug, profile)
    return await _confirm_with_provider(client, token, slug)


def _claims(**overrides) -> dict:
    """Return verified-token claims for a routine provider user"""
    return {
        "sub": "subject-1",
        "email": "sso-user@example.com",
        "email_verified": True,
        "given_name": "Sso",
        "family_name": "User",
        **overrides,
    }
