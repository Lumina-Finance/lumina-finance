"""Changing a sign-in provider's issuer

These tests catch a sign-in matching a linked account by provider and subject alone, since a subject is unique only
within its issuer. Each links a sign-in under one issuer, restarts with another issuer for the same provider, and signs in with the
same subject
"""

import uuid
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import select

from app.models.auth import AuthIdentity
from app.models.base import AuthProvider
from app.models.oidc import OidcIdentity
from app.services.auth import sign_in_providers
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _get_auth_header, _seed_currency, _start_link, sign_up_confirmed
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    ISSUER,
    _claims,
    _keep_sessions_through_a_restart,
    _restart_with_provider,
    _seed_provider,
    _sign_up_through_provider,
    _start_sign_in,
    register_provider,
)

# The issuer the provider moves to. Its users have the same subjects as the first issuer's
NEW_ISSUER = "https://new-idp.test"


async def _sign_in(client, provider_protocol, **claims):
    """Return the callback response of a provider sign-in with the claims"""
    provider_protocol["claims"] = _claims(**claims)
    state = await _start_sign_in(client)
    return await client.post("/auth/oidc/callback", json={"code": "any", "state": state})


async def _sign_up(client, provider_protocol) -> tuple[str, dict]:
    """Create an account through the provider for the default claims and return its id and auth header"""
    await _seed_currency()
    provider_protocol["claims"] = _claims()
    completed = await _sign_up_through_provider(client, mailbox)
    assert completed.status_code == 200
    return completed.json()["user"]["id"], _get_auth_header(completed)


async def _identities() -> list[OidcIdentity]:
    """Return every stored linked sign-in"""
    async with TestSession() as session:
        return list((await session.execute(select(OidcIdentity).order_by(OidcIdentity.created_at))).scalars())


async def test_sign_in_at_a_new_issuer_is_offered_a_new_account(client, provider_protocol, monkeypatch):
    """A subject at the new issuer matches no link made under the old one"""
    await _seed_provider()
    await _sign_up(client, provider_protocol)
    [linked] = await _identities()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    resp = await _sign_in(client, provider_protocol, email="alex@new-idp.test")

    assert resp.status_code == 200
    body = resp.json()
    assert provider_protocol["discovered"][-1] == NEW_ISSUER, "the token is verified against the new issuer"
    assert body["onboarding_required"] is True, "the person is offered a new account of their own"
    assert "access_token" not in body, "no session starts"
    assert "refresh_token" not in resp.cookies, "no session cookie is set"
    [kept] = await _identities()
    assert kept.last_login_at == linked.last_login_at, "the earlier link records no sign-in"


async def test_sign_in_after_a_secret_rotation_keeps_working(client, provider_protocol, monkeypatch):
    """A new client secret under the same issuer signs the linked account in as before"""
    await _seed_provider()
    user_id, _ = await _sign_up(client, provider_protocol)
    await _restart_with_provider(monkeypatch, ISSUER, client_secret="rotated-secret")

    resp = await _sign_in(client, provider_protocol)

    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == user_id
    assert provider_protocol["exchanges"][-1]["client_secret"] == "rotated-secret"


async def test_a_new_issuer_with_no_links_signs_up_and_back_in(client, provider_protocol, monkeypatch):
    """A changed issuer with nothing linked starts, and an account made under it signs back in"""
    await _seed_provider()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    user_id, _ = await _sign_up(client, provider_protocol)
    resp = await _sign_in(client, provider_protocol)

    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == user_id
    assert [identity.issuer for identity in await _identities()] == [NEW_ISSUER]


async def test_changing_the_issuer_back_signs_the_old_links_in_again(client, provider_protocol, monkeypatch):
    """Links made under the first issuer sign in again once the provider is back on it"""
    await _seed_provider()
    user_id, _ = await _sign_up(client, provider_protocol)
    await _restart_with_provider(monkeypatch, NEW_ISSUER)
    await _restart_with_provider(monkeypatch, ISSUER)

    resp = await _sign_in(client, provider_protocol)

    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == user_id


async def test_the_same_subject_links_again_under_the_new_issuer(client, provider_protocol, monkeypatch):
    """Settings lists only links that sign in, and the account links again under the new issuer and signs in with it"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    auth, user_id = _get_auth_header(signup), signup.json()["user"]["id"]
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": await _start_link(client, auth)})
    assert linked.status_code == 200
    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    listed_before = (await client.get("/auth/oidc/identities", headers=auth)).json()["identities"]
    relinked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": await _start_link(client, auth)})
    listed_after = (await client.get("/auth/oidc/identities", headers=auth)).json()["identities"]
    signed_in = await _sign_in(client, provider_protocol)

    assert listed_before == [], "a link under the old issuer is not listed"
    assert relinked.status_code == 200, "the subject is not taken under the new issuer"
    assert len(listed_after) == 1
    assert signed_in.status_code == 200
    assert signed_in.json()["user"]["id"] == user_id, "the new link signs in"
    assert sorted(identity.issuer for identity in await _identities()) == [ISSUER, NEW_ISSUER]


async def test_a_link_under_an_old_issuer_does_not_count_as_a_way_to_sign_in(client, provider_protocol, monkeypatch):
    """A passwordless account can't remove its only working link while one under an old issuer is left"""
    await _seed_provider()
    user_id, auth = await _sign_up(client, provider_protocol)
    await _keep_sessions_through_a_restart()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)
    working_id = uuid.uuid4()
    async with TestSession() as session:
        session.add(
            OidcIdentity(
                id=working_id,
                user_id=uuid.UUID(user_id),
                provider_id=(await _identities())[0].provider_id,
                issuer=NEW_ISSUER,
                subject="subject-2",
                email=_claims()["email"],
            )
        )
        await session.commit()

    reauth = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})
    state = parse_qs(urlsplit(reauth.json()["authorization_url"]).query)["state"][0]
    provider_protocol["claims"] = _claims(sub="subject-2")
    proved = await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "any", "state": state})
    resp = await client.post(f"/auth/oidc/identities/{working_id}/remove", headers=auth)

    assert proved.status_code == 204, "the link under the new issuer steps up"
    assert resp.status_code == 409
    assert resp.json()["detail"] == "Set a password before removing the only way to sign in"
    assert len(await _identities()) == 2, "nothing is removed"


async def test_reauth_through_a_link_under_an_old_issuer_is_refused(client, provider_protocol, monkeypatch):
    """A passwordless account can't step up through a provider it is linked to only under an old issuer"""
    await _seed_provider()
    _, auth = await _sign_up(client, provider_protocol)
    await _keep_sessions_through_a_restart()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    resp = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Linked sign-in not found"


async def test_sign_in_matches_under_the_verified_issuer(client, provider_protocol, monkeypatch):
    """A token verified against the registered issuer is matched under that issuer, not the stored row's"""
    await _seed_provider()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)
    await _sign_up(client, provider_protocol)

    # Another process has seeded the row with the new issuer while this one still holds the old definition
    monkeypatch.setattr(sign_in_providers, "_added", {})
    monkeypatch.setattr(sign_in_providers, "_is_sealed", False)
    register_provider("test-idp", ISSUER)
    resp = await _sign_in(client, provider_protocol, email="alex@idp.test")

    assert resp.status_code == 200
    assert provider_protocol["discovered"][-1] == ISSUER, "the token is verified against the old issuer"
    assert resp.json()["onboarding_required"] is True, "the link made under the new issuer is not matched"


async def test_reauth_finished_after_an_issuer_change_is_refused_for_a_link_under_the_old_issuer(client, provider_protocol, monkeypatch):
    """A step-up begun before the change matches only links under the issuer it finishes under"""
    await _seed_provider()
    _, auth = await _sign_up(client, provider_protocol)
    reauth = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": "test-idp"})
    state = parse_qs(urlsplit(reauth.json()["authorization_url"]).query)["state"][0]
    await _keep_sessions_through_a_restart()
    await _restart_with_provider(monkeypatch, NEW_ISSUER)

    provider_protocol["claims"] = _claims()
    resp = await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "any", "state": state})

    assert resp.status_code == 401
    assert resp.json()["detail"] == "Single sign-on failed"
    assert "oidc_reauth_stepup" not in resp.cookies, "no step-up proof is given"


async def test_unlinking_the_new_link_keeps_the_sign_in_method_while_an_old_link_is_stored(client, provider_protocol, monkeypatch):
    """The account still records provider sign-in while a link under the old issuer could sign in again"""
    await _seed_currency()
    signup = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]})
    auth = _get_auth_header(signup)
    await _seed_provider()
    provider_protocol["claims"] = _claims()
    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": await _start_link(client, auth)})
    await _restart_with_provider(monkeypatch, NEW_ISSUER)
    relinked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "any", "state": await _start_link(client, auth)})
    assert (linked.status_code, relinked.status_code) == (200, 200)

    resp = await client.post(
        f"/auth/oidc/identities/{relinked.json()['id']}/remove", headers=auth, json={"password": SIGNUP_PAYLOAD["password"]}
    )

    assert resp.status_code == 204
    assert [identity.issuer for identity in await _identities()] == [ISSUER], "only the new link is removed"
    async with TestSession() as session:
        methods = (await session.execute(select(AuthIdentity).where(AuthIdentity.auth_provider == AuthProvider.OIDC))).scalars().all()
    assert len(methods) == 1, "provider sign-in stays recorded for the old link"
