"""Unlink guard tests: a link to a sign-in provider the install no longer offers is not a way to sign in

These tests catch the guard counting a removed provider's link as a way in, so a passwordless account
could remove its only working provider, and the app deleting such a link on its own
"""

import uuid
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app.models.oidc import OidcIdentity, OidcProvider
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _get_auth_header, _seed_currency, sign_up_confirmed
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    ISSUER,
    _claims,
    _restart_with_provider,
    _seed_provider,
    _sign_up_through_provider,
    register_provider,
)

# The provider the install stops offering, beside the default one the account signed up through
GONE_SLUG = "gone-idp"
GONE_ISSUER = f"https://{GONE_SLUG}.test"


async def _link_gone_provider(gone: OidcProvider) -> None:
    """Link the account signed up through test-idp to the other provider as well"""
    async with TestSession() as session:
        [own] = (await session.execute(select(OidcIdentity))).scalars().all()
        session.add(OidcIdentity(user_id=own.user_id, provider_id=gone.id, issuer=GONE_ISSUER, subject="gone-subject", email=own.email))
        await session.commit()


async def _passwordless_account_with_a_removed_provider(
    client, provider_protocol, monkeypatch, removed_by: str = "restart"
) -> tuple[dict, dict[str, str]]:
    """Return the auth header and identity ids, by slug, of a passwordless account linked to test-idp and to a provider that can't sign in

    removed_by says how: "restart" leaves the other provider's row disabled and unregistered, as startup does
    once the install stops offering it, "unregistered" leaves its row enabled with no provider registered in
    this process, and "disabled" leaves it registered with its row disabled
    """
    await _seed_currency()
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    auth = _get_auth_header(await _sign_up_through_provider(client, mailbox))
    if removed_by == "restart":
        await _link_gone_provider(await _seed_provider(slug=GONE_SLUG))
        await _restart_with_provider(monkeypatch, ISSUER)
    elif removed_by == "unregistered":
        await _link_gone_provider(await _seed_provider(slug=GONE_SLUG, registered=False))
    else:
        await _link_gone_provider(await _seed_provider(slug=GONE_SLUG, enabled=False))
        register_provider(GONE_SLUG, GONE_ISSUER)
    return auth, await _identity_ids()


async def _identity_ids() -> dict[str, str]:
    async with TestSession() as session:
        rows = (await session.execute(select(OidcProvider.slug, OidcIdentity.id).join(OidcProvider))).all()
    return {slug: str(identity_id) for slug, identity_id in rows}


async def _remove_after_reauth(client, auth, identity_id: str):
    """Re-confirm through test-idp, as a passwordless account does, then remove the link"""
    reauth = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})
    state = parse_qs(urlsplit(reauth.json()["authorization_url"]).query)["state"][0]
    assert (await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "any", "state": state})).status_code == 204
    return await client.post(f"/auth/oidc/identities/{identity_id}/remove", headers=auth)


@pytest.mark.parametrize("removed_by", ["restart", "unregistered", "disabled"])
async def test_unlink_of_the_only_working_provider_beside_a_removed_one_is_refused(client, provider_protocol, monkeypatch, removed_by):
    """The removed provider's link can't sign anyone in, so it doesn't stand in for the working one"""
    auth, ids = await _passwordless_account_with_a_removed_provider(client, provider_protocol, monkeypatch, removed_by)
    if removed_by == "restart":
        async with TestSession() as session:
            assert (await session.execute(select(OidcProvider.enabled).where(OidcProvider.slug == GONE_SLUG))).scalar_one() is False

    resp = await _remove_after_reauth(client, auth, ids["test-idp"])

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Set a password before removing the only way to sign in"
    assert await _identity_ids() == ids


async def test_the_removed_providers_link_can_be_removed_and_the_working_one_stays(client, provider_protocol, monkeypatch):
    """The removed provider's link was never a way in, so the user can still remove it"""
    auth, ids = await _passwordless_account_with_a_removed_provider(client, provider_protocol, monkeypatch)

    resp = await _remove_after_reauth(client, auth, ids[GONE_SLUG])

    assert resp.status_code == 204
    assert await _identity_ids() == {"test-idp": ids["test-idp"]}


async def test_offering_the_provider_again_brings_its_link_back_as_a_way_in(client, provider_protocol, monkeypatch):
    """The link was kept, so once the install offers the provider again the other one can go"""
    auth, ids = await _passwordless_account_with_a_removed_provider(client, provider_protocol, monkeypatch)
    await _restart_with_provider(monkeypatch, ISSUER, also=(GONE_SLUG,))

    resp = await _remove_after_reauth(client, auth, ids["test-idp"])

    assert resp.status_code == 204
    assert await _identity_ids() == {GONE_SLUG: ids[GONE_SLUG]}


async def test_a_password_account_linked_only_to_a_removed_provider_keeps_signing_in_and_sees_the_link(client, monkeypatch):
    """Settings marks the link as no longer offered from the provider list, so the link list keeps it, and the password still works"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, SIGNUP_PAYLOAD)
    auth = _get_auth_header(signup)
    gone = await _seed_provider(slug=GONE_SLUG)
    async with TestSession() as session:
        session.add(
            OidcIdentity(
                user_id=uuid.UUID(signup.json()["user"]["id"]),
                provider_id=gone.id,
                issuer=GONE_ISSUER,
                subject="gone-subject",
                email=SIGNUP_PAYLOAD["email"],
            )
        )
        await session.commit()
    await _restart_with_provider(monkeypatch, ISSUER)

    signed_in = await client.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]})
    listed = (await client.get("/auth/oidc/identities", headers=auth)).json()["identities"]
    offered = (await client.get("/auth/oidc/providers")).json()["providers"]

    assert signed_in.status_code == 200
    assert [row["provider_slug"] for row in listed] == [GONE_SLUG]
    assert GONE_SLUG not in [provider["slug"] for provider in offered]
