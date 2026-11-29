"""The registry of the sign-in providers a process offers"""

import pytest

from app.config.oidc import SignInProvider
from app.models.oidc import OidcProvider
from app.services.auth import sign_in_providers
from app.services.auth.sign_in_providers import (
    definition_for,
    endpoint_hosts_for,
    endpoint_hosts_setting_for,
    provider_with_issuer,
    registered_providers,
    seal_sign_in_providers,
)
from tests.routes.support.oidc_helpers import (  # noqa: F401  (a fixture every test here runs under)
    EXAMPLE_ISSUER,
    empty_sign_in_registry,
    register_example_provider,
    register_provider,
)

_ENVIRONMENT_PROVIDER = SignInProvider(
    slug="generic",
    display_name="OIDC",
    issuer="https://env.example.test",
    client_id="env-client",
    client_secret="env-secret",
    endpoint_hosts=frozenset({"keys.env.example.test"}),
)


@pytest.fixture
def environment_provider(monkeypatch):
    """Make the environment turn on one provider"""
    monkeypatch.setattr(sign_in_providers, "OIDC_PROVIDER_CONFIGS", [_ENVIRONMENT_PROVIDER])
    return _ENVIRONMENT_PROVIDER


def test_added_providers_follow_the_environments_in_the_order_they_were_added(environment_provider):
    """The environment's provider comes first, then each added one in turn"""
    second = register_example_provider()
    third = register_provider("third", "https://third.example.test")

    assert registered_providers() == [environment_provider, second, third]


def test_a_slug_already_added_is_refused_and_the_first_provider_stays(environment_provider):
    """Two providers never share a slug, whichever came first"""
    first = register_example_provider()

    with pytest.raises(RuntimeError, match="slug 'example' is already registered"):
        register_example_provider(issuer="https://other.example.test")

    assert registered_providers() == [environment_provider, first]


def test_the_environments_slug_is_refused_for_an_added_provider(environment_provider):
    """Code cannot take the slug the environment's provider has"""
    with pytest.raises(RuntimeError, match="slug 'generic' is already registered"):
        register_provider("generic", "https://other.example.test")


def test_an_issuer_already_added_is_refused(environment_provider):
    """Two providers never share an issuer, since a token's issuer must name one of them"""
    register_example_provider()

    with pytest.raises(RuntimeError, match="'other' has an issuer or alias of 'example'"):
        register_provider("other", EXAMPLE_ISSUER)


def test_the_environments_issuer_is_refused_for_an_added_provider(environment_provider):
    """Code cannot add a provider with the issuer the environment's has"""
    with pytest.raises(RuntimeError, match="'other' has an issuer or alias of 'generic'"):
        register_provider("other", environment_provider.issuer)


def test_an_invalid_provider_is_refused_and_not_registered():
    """A provider that fails the checks the environment's meets is never added"""
    with pytest.raises(RuntimeError, match="needs a client secret"):
        register_example_provider(client_secret="")

    assert registered_providers() == []


def test_no_provider_is_taken_after_the_providers_are_seeded():
    """Seeding fixes the set, so a provider added later would have no row and is refused"""
    first = register_example_provider()

    assert seal_sign_in_providers() == [first]
    with pytest.raises(RuntimeError, match="'late' was added after the providers were seeded"):
        register_provider("late", "https://late.example.test")

    assert registered_providers() == [first]


def test_a_stored_row_finds_its_provider_by_slug_and_a_row_with_none_finds_nothing():
    """A row is described by the provider with its slug, and a slug nobody registered describes nothing"""
    provider = register_example_provider()

    assert definition_for(OidcProvider(slug="example")) is provider
    assert definition_for(OidcProvider(slug="unregistered")) is None


def test_endpoint_hosts_come_from_the_provider_with_the_issuer(environment_provider):
    """A provider's extra hosts are those of its own registration, and an issuer nobody registered has none"""
    register_example_provider(endpoint_hosts=frozenset({"keys.example.test"}))

    assert endpoint_hosts_for(EXAMPLE_ISSUER) == {"keys.example.test"}
    assert endpoint_hosts_for(environment_provider.issuer) == {"keys.env.example.test"}
    assert endpoint_hosts_for("https://unknown.example.test") == frozenset()


def test_only_the_environments_provider_has_a_setting_to_name_for_its_hosts(environment_provider):
    """The refusal names the setting for the environment's provider and says "its endpoint hosts" for any other"""
    register_example_provider()

    assert endpoint_hosts_setting_for(environment_provider.issuer) == "OIDC_GENERIC_ENDPOINT_HOSTS"
    assert endpoint_hosts_setting_for(EXAMPLE_ISSUER) == "its endpoint hosts"


@pytest.mark.parametrize(
    ("added", "message"),
    [
        ({"issuer_aliases": frozenset({EXAMPLE_ISSUER})}, "'other' has an issuer or alias of 'example'"),
        ({"issuer_aliases": frozenset({"id.example.test"})}, "'other' has an issuer or alias of 'example'"),
        ({"issuer": "https://alias.example.test"}, "'other' has an issuer or alias of 'example'"),
    ],
    ids=["alias is another's issuer", "alias is another's alias", "issuer is another's alias"],
)
def test_no_spelling_of_one_providers_issuer_may_be_another_providers(added, message):
    """A token's issuer must name one provider, so an alias is held against every issuer and alias already registered"""
    register_example_provider(issuer_aliases=frozenset({"id.example.test", "https://alias.example.test"}))

    with pytest.raises(RuntimeError, match=message):
        register_provider("other", **{"issuer": "https://other.example.test", **added})

    assert [provider.slug for provider in registered_providers()] == ["example"]


def test_an_alias_is_held_against_the_environments_issuer_too(environment_provider):
    """Code cannot give a provider an alias that is the issuer the environment's provider has"""
    with pytest.raises(RuntimeError, match="'other' has an issuer or alias of 'generic'"):
        register_provider("other", "https://other.example.test", issuer_aliases=frozenset({environment_provider.issuer}))


def test_the_provider_with_an_issuer_is_found_by_its_issuer_or_any_alias(environment_provider):
    """Either spelling finds the one provider, and a spelling nobody registered finds none"""
    provider = register_example_provider(issuer_aliases=frozenset({"id.example.test"}))

    assert provider_with_issuer(EXAMPLE_ISSUER) is provider
    assert provider_with_issuer("id.example.test") is provider
    assert provider_with_issuer(environment_provider.issuer) is environment_provider
    assert provider_with_issuer("https://unknown.example.test") is None
