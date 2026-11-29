"""The logo route and the logo address the provider list carries"""

from sqlalchemy import update

from app.models.oidc import OidcProvider
from app.services.auth import sign_in_providers
from tests.conftest import TestSession
from tests.routes.support.oidc_helpers import EXAMPLE_SLUG, _seed_example_provider, _seed_provider

PNG = b"\x89PNG\r\n\x1a\n" + b"png-body"
LOGO_PATH = f"/auth/oidc/providers/{EXAMPLE_SLUG}/logo"


def _logo_file(tmp_path):
    """Write the logo the provider under test brings and return its path"""
    path = tmp_path / "logo.png"
    path.write_bytes(PNG)
    return path


async def test_the_logo_is_served_with_its_type_a_long_cache_and_no_sniffing(client, tmp_path):
    """The address is versioned, so the answer is cached for good, and the type is fixed against sniffing"""
    await _seed_example_provider(logo_path=_logo_file(tmp_path))

    resp = await client.get(LOGO_PATH)

    assert resp.status_code == 200
    assert resp.content == PNG
    assert resp.headers["content-type"] == "image/png"
    assert resp.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert resp.headers["x-content-type-options"] == "nosniff"


async def test_the_logo_needs_no_sign_in(client, tmp_path):
    """The login page draws the logo before anyone is signed in"""
    await _seed_example_provider(logo_path=_logo_file(tmp_path))

    assert (await client.get(LOGO_PATH)).status_code == 200


async def test_a_provider_without_a_logo_has_none_to_serve(client):
    """A provider that brought no logo answers as an unknown one"""
    await _seed_example_provider()

    resp = await client.get(LOGO_PATH)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Unknown sign-in provider"}


async def test_an_unknown_provider_has_no_logo(client):
    """A slug nothing stores answers the same as one with no logo"""
    resp = await client.get("/auth/oidc/providers/nowhere/logo")

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Unknown sign-in provider"}


async def test_a_disabled_provider_serves_no_logo(client, tmp_path):
    """Turning a provider off takes its logo down with its button"""
    row = await _seed_example_provider(logo_path=_logo_file(tmp_path))
    async with TestSession() as session:
        await session.execute(update(OidcProvider).where(OidcProvider.id == row.id).values(enabled=False))
        await session.commit()

    assert (await client.get(LOGO_PATH)).status_code == 404


async def test_a_stored_provider_this_process_has_no_definition_for_serves_no_logo(client, tmp_path, monkeypatch):
    """A stored row this process registered nothing for is unknown and holds no logo"""
    await _seed_example_provider(logo_path=_logo_file(tmp_path))
    monkeypatch.setattr(sign_in_providers, "_added", {})
    monkeypatch.setattr(sign_in_providers, "_logos", {})

    assert (await client.get(LOGO_PATH)).status_code == 404


async def test_a_slug_longer_than_a_slug_can_be_is_refused_before_any_lookup(client):
    """The path carries the same length limit as the other provider routes"""
    resp = await client.get(f"/auth/oidc/providers/{'a' * 51}/logo")

    assert resp.status_code == 422


async def test_the_provider_list_carries_the_versioned_logo_address_or_none(client, tmp_path):
    """A provider with a logo is offered with its address, and one without says so with null"""
    await _seed_example_provider(logo_path=_logo_file(tmp_path))
    await _seed_provider(slug="plain")

    providers = {provider["slug"]: provider for provider in (await client.get("/auth/oidc/providers")).json()["providers"]}

    assert providers[EXAMPLE_SLUG]["logo_url"].startswith(f"{LOGO_PATH}?v=")
    assert providers["plain"]["logo_url"] is None


async def test_only_the_served_logo_escapes_the_sign_in_no_store_rule(client, tmp_path):
    """The logo caches for good, while its refusal and every other answer under the prefix stay no-store"""
    await _seed_example_provider(logo_path=_logo_file(tmp_path))

    assert (await client.get("/auth/oidc/providers")).headers["cache-control"] == "no-store"
    assert (await client.get("/auth/oidc/providers/nowhere/logo")).headers["cache-control"] == "no-store"
    assert (await client.get(LOGO_PATH)).headers["cache-control"] == "public, max-age=31536000, immutable"
