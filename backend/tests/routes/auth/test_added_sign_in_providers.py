"""Sign-in routes with a provider added by code: what a process that registers none of its stored rows serves, and the secret it sends"""

import logging

import pytest
from sqlalchemy import select

from app.models.oidc import OidcAuthorizationRequest, OidcProvider
from app.services.auth import sign_in_providers
from tests.conftest import TestSession
from tests.routes.support.oidc_helpers import (
    EXAMPLE_DISPLAY_NAME,
    EXAMPLE_SLUG,
    _claims,
    _seed_example_provider,
    _seed_provider,
    _start_sign_in,
)

_CALLBACK_PATH = "/auth/oidc/callback"


async def _finish_sign_in(client, slug: str = EXAMPLE_SLUG):
    """Begin a sign-in at the provider and post the callback, returning the callback's response"""
    state = await _start_sign_in(client, slug)
    return await client.post(_CALLBACK_PATH, json={"code": "any", "state": state})


async def test_the_provider_list_names_only_registered_providers(client):
    """A stored provider this process has no definition for gets no button, since its sign-in could not start"""
    await _seed_example_provider()
    await _seed_provider(slug="stored-only", registered=False)

    resp = await client.get("/auth/oidc/providers")

    assert resp.status_code == 200
    assert resp.json()["providers"] == [{"slug": EXAMPLE_SLUG, "display_name": EXAMPLE_DISPLAY_NAME, "logo_url": None}]


async def test_authorize_refuses_a_stored_provider_this_process_has_no_definition_for(client):
    """An enabled stored row nothing registered describes is unknown, and its stored values start nothing"""
    await _seed_provider(slug="stored-only", registered=False)

    resp = await client.post("/auth/oidc/stored-only/authorize")

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Unknown sign-in provider"}
    async with TestSession() as session:
        assert (await session.execute(select(OidcAuthorizationRequest))).first() is None, "no roundtrip was stored"


async def test_callback_refuses_a_provider_registered_no_more_and_creates_nothing(client, provider_protocol, monkeypatch):
    """A roundtrip begun while the provider was registered fails to complete once this process has no definition for it"""
    await _seed_example_provider()
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    provider_protocol["claims"] = _claims()
    monkeypatch.setattr(sign_in_providers, "_added", {})

    resp = await client.post(_CALLBACK_PATH, json={"code": "any", "state": state})

    assert resp.status_code == 401
    assert resp.json() == {"detail": "Single sign-on failed"}
    assert provider_protocol["exchanges"] == [], "the provider was never asked"


async def test_a_string_secret_is_sent_as_stored_with_the_page_callback(client, provider_protocol):
    """A provider with a text secret gets its stored secret and the sign-in page's callback address"""
    await _seed_example_provider(client_secret="stored-secret")
    provider_protocol["claims"] = _claims()

    resp = await _finish_sign_in(client)

    assert resp.status_code == 200
    (exchange,) = provider_protocol["exchanges"]
    assert exchange["client_secret"] == "stored-secret"
    assert exchange["redirect_uri"].endswith("/auth/oidc/callback")


async def test_a_secret_function_is_called_at_each_token_request_and_nothing_is_stored(client, provider_protocol):
    """Two token requests call the function twice and send each value it made, and the row holds no secret"""
    made = iter(["first-secret", "second-secret"])
    row = await _seed_example_provider(client_secret=lambda: next(made))
    provider_protocol["claims"] = _claims()

    assert (await _finish_sign_in(client)).status_code == 200
    assert (await _finish_sign_in(client)).status_code == 200

    assert [exchange["client_secret"] for exchange in provider_protocol["exchanges"]] == ["first-secret", "second-secret"]
    assert row.client_secret_encrypted is None
    async with TestSession() as session:
        assert (await session.get(OidcProvider, row.id)).client_secret_encrypted is None


@pytest.mark.parametrize("made", [lambda: "", lambda: None, lambda: 42], ids=["empty", "none", "not text"])
async def test_a_secret_function_that_makes_no_text_fails_the_sign_in_as_a_provider_outage(client, provider_protocol, caplog, made):
    """A function that returns nothing usable stops the token request, logging the provider's slug and no value"""
    await _seed_example_provider(client_secret=made)
    provider_protocol["claims"] = _claims()

    with caplog.at_level(logging.WARNING):
        resp = await _finish_sign_in(client)

    assert resp.status_code == 502
    assert resp.json() == {"detail": "Identity provider unavailable"}
    assert provider_protocol["exchanges"] == []
    assert EXAMPLE_SLUG in caplog.text


async def test_a_secret_function_that_raises_fails_the_sign_in_and_keeps_what_it_raised_out_of_the_log(client, provider_protocol, caplog):
    """What the function raised can quote the credentials it works from, so only the slug and the error's type are logged"""

    def fail() -> str:
        """Raise an error that quotes a credential"""
        raise RuntimeError("vault answered with token-abc-123")

    await _seed_example_provider(client_secret=fail)
    provider_protocol["claims"] = _claims()

    with caplog.at_level(logging.DEBUG):
        resp = await _finish_sign_in(client)

    assert resp.status_code == 502
    assert resp.json() == {"detail": "Identity provider unavailable"}
    assert f"'{EXAMPLE_SLUG}' could not make its client secret (RuntimeError)" in caplog.text
    assert "token-abc-123" not in caplog.text


async def test_a_text_secret_with_no_stored_value_fails_the_sign_in_as_a_provider_outage(client, provider_protocol):
    """A row whose stored secret is missing, though the provider's secret is text, is not sent in the secret's place"""
    row = await _seed_example_provider(client_secret="stored-secret")
    async with TestSession() as session:
        stored = await session.get(OidcProvider, row.id)
        stored.client_secret_encrypted = None
        await session.commit()
    provider_protocol["claims"] = _claims()

    resp = await _finish_sign_in(client)

    assert resp.status_code == 502
    assert provider_protocol["exchanges"] == []


@pytest.mark.parametrize("email_verified", [True, "true"])
async def test_the_text_true_verifies_the_email_like_the_boolean(client, provider_protocol, email_verified):
    """A provider that sends email_verified as the text true onboards a new user as one that sent the boolean"""
    await _seed_example_provider()
    provider_protocol["claims"] = _claims(email_verified=email_verified)

    resp = await _finish_sign_in(client)

    assert resp.status_code == 200
    assert resp.json()["onboarding_required"] is True
