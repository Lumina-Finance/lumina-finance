"""Sign-in provider seeding tests"""

import pytest
from sqlalchemy import select

from app.config.oidc import SignInProvider
from app.encryption import decrypt
from app.models.oidc import OidcIdentity, OidcProvider
from app.models.user import User
from app.services.auth.oidc_providers import sync_oidc_providers
from tests.conftest import TestSession
from tests.routes.support import _seed_currency


def _config(slug: str = "test-idp", **overrides) -> SignInProvider:
    """Return a provider with defaults suitable for seeding tests"""
    values = {
        "slug": slug,
        "display_name": "Test IdP",
        "issuer": "https://idp.test",
        "client_id": "client-123",
        "client_secret": "secret-abc",
        "scopes": "openid email profile",
        "endpoint_hosts": frozenset(),
        **overrides,
    }
    return SignInProvider(**values)


async def _get_provider(slug: str) -> OidcProvider | None:
    """Return the stored provider row for a slug"""
    async with TestSession() as session:
        result = await session.execute(select(OidcProvider).where(OidcProvider.slug == slug))
        return result.scalar_one_or_none()


async def _sync(*providers: SignInProvider) -> None:
    """Seed the provider table from the providers, in a session of its own"""
    async with TestSession() as session:
        await sync_oidc_providers(session, list(providers))


async def test_sync_inserts_declared_provider():
    """A declared provider is inserted with its secret encrypted at rest"""
    await _sync(_config())

    provider = await _get_provider("test-idp")
    assert provider is not None
    assert provider.enabled is True
    assert provider.issuer == "https://idp.test"
    assert provider.client_secret_encrypted != "secret-abc"
    assert decrypt(provider.client_secret_encrypted) == "secret-abc"


async def test_sync_stores_no_secret_for_a_provider_whose_secret_is_made_at_each_request():
    """A secret function's value is never stored, so the row holds none"""
    await _sync(_config(client_secret=lambda: "made-at-the-request"))

    provider = await _get_provider("test-idp")
    assert provider.client_secret_encrypted is None


async def test_sync_replaces_a_stored_secret_when_a_provider_starts_making_its_secret():
    """Moving a provider to a secret function drops the secret kept for its text"""
    await _sync(_config())
    await _sync(_config(client_secret=lambda: "made-at-the-request"))

    provider = await _get_provider("test-idp")
    assert provider.client_secret_encrypted is None


async def test_sync_updates_existing_provider_in_place():
    """Redeclaring a slug updates the row so credential rotations apply on restart"""
    await _sync(_config())
    await _sync(_config(client_id="rotated-id", client_secret="rotated-secret"))

    provider = await _get_provider("test-idp")
    assert provider.client_id == "rotated-id"
    assert decrypt(provider.client_secret_encrypted) == "rotated-secret"


async def test_sync_disables_removed_provider():
    """A provider dropped from the registered ones is disabled rather than deleted"""
    await _sync(_config())
    await _sync()

    provider = await _get_provider("test-idp")
    assert provider is not None
    assert provider.enabled is False


async def test_sync_reenables_redeclared_provider():
    """A disabled provider comes back when its slug is declared again"""
    await _sync(_config())
    await _sync()
    await _sync(_config())

    provider = await _get_provider("test-idp")
    assert provider.enabled is True


async def _link_identity(provider: OidcProvider) -> None:
    """Give a provider row a user linked through it under its issuer"""
    await _seed_currency()
    async with TestSession() as session:
        user = User(email="linked@example.com", first_name="Linked", tz="America/Toronto", base_currency="CAD")
        session.add(user)
        await session.flush()
        session.add(
            OidcIdentity(user_id=user.id, provider_id=provider.id, issuer=provider.issuer, subject="subject-1", email="linked@example.com")
        )
        await session.commit()


async def test_sync_gives_a_provider_the_row_nothing_registered_names_that_has_its_issuer():
    """A provider under a new slug takes over the stored row of its issuer, so identities linked through it stay"""
    await _sync(_config("old-slug"))
    old = await _get_provider("old-slug")
    await _link_identity(old)

    await _sync(_config("new-slug", display_name="Renamed"))

    taken = await _get_provider("new-slug")
    assert taken.id == old.id
    assert taken.display_name == "Renamed"
    assert taken.enabled is True
    assert await _get_provider("old-slug") is None
    async with TestSession() as session:
        identity = (await session.execute(select(OidcIdentity))).scalar_one()
    assert identity.provider_id == old.id


async def test_sync_adds_a_row_for_a_provider_whose_issuer_no_stored_row_has():
    """A provider with a new issuer is a different provider, so the stored one is disabled and keeps its row"""
    await _sync(_config("old-slug"))

    await _sync(_config("new-slug", issuer="https://other.test"))

    assert (await _get_provider("old-slug")).enabled is False
    assert (await _get_provider("new-slug")).issuer == "https://other.test"


async def test_sync_leaves_a_row_that_another_registered_provider_names_to_that_provider():
    """A row whose slug is registered is never taken over, even by a provider declaring its issuer"""
    await _sync(_config("first"))

    await _sync(_config("first"), _config("second", issuer="https://idp.test"))

    assert (await _get_provider("first")).enabled is True
    assert (await _get_provider("second")) is not None


async def test_sync_refuses_to_pick_between_stored_rows_with_the_same_issuer():
    """Two stored rows nothing registered names, both with the issuer, leave no way to tell which the provider continues"""
    await _sync(_config("one"))
    await _sync(_config("one"), _config("two", issuer="https://other.test"))
    async with TestSession() as session:
        other = (await session.execute(select(OidcProvider).where(OidcProvider.slug == "two"))).scalar_one()
        other.issuer = "https://idp.test"
        await session.commit()

    with pytest.raises(RuntimeError, match="cannot take over a stored provider, since one, two all have its issuer"):
        await _sync(_config("three"))

    assert (await _get_provider("three")) is None
    assert (await _get_provider("one")).enabled is True, "the refused seeding changed no row"
