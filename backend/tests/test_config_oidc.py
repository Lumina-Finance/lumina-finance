"""OIDC provider environment declaration tests"""

import os

import pytest

from app.config import oidc
from app.config.oidc import SignInProvider, load_oidc_provider_configs, validate_sign_in_provider


@pytest.fixture(autouse=True)
def clean_oidc_env(monkeypatch):
    """Isolate each test from the developer's own OIDC declarations

    The loader also needs a public app origin so declared providers pass the callback check
    """
    for key in list(os.environ):
        if key.startswith("OIDC_"):
            monkeypatch.delenv(key)
    monkeypatch.setattr(oidc, "APP_URL", "http://app.test")


def _declare_generic(monkeypatch, **overrides):
    """Configure a complete generic provider block, with fields removable through overrides"""
    values = {
        "OIDC_GENERIC_ISSUER": "https://idp.test",
        "OIDC_GENERIC_CLIENT_ID": "client-123",
        "OIDC_GENERIC_CLIENT_SECRET": "secret-abc",
        **overrides,
    }
    for key, value in values.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)


def test_no_declaration_yields_no_providers():
    """An environment without a generic client id enables nothing"""
    assert load_oidc_provider_configs() == []


def test_generic_provider_loads_with_default_display_name(monkeypatch):
    """A generic provider loads its block and falls back to the neutral display name"""
    _declare_generic(monkeypatch)

    configs = load_oidc_provider_configs()

    assert len(configs) == 1
    assert configs[0].slug == "generic"
    assert configs[0].issuer == "https://idp.test"
    assert configs[0].display_name == "OIDC"


def test_generic_display_name_override(monkeypatch):
    """An operator-supplied display name labels the sign-in button"""
    _declare_generic(monkeypatch, OIDC_GENERIC_DISPLAY_NAME="Authentik")

    configs = load_oidc_provider_configs()

    assert configs[0].display_name == "Authentik"


def test_generic_requires_issuer(monkeypatch):
    """A generic provider without an issuer fails loudly at startup"""
    _declare_generic(monkeypatch, OIDC_GENERIC_ISSUER=None)

    with pytest.raises(RuntimeError, match="OIDC_GENERIC_ISSUER"):
        load_oidc_provider_configs()


def test_generic_disabled_without_client_id(monkeypatch):
    """The client id is the enable switch, so a block missing it stays off"""
    _declare_generic(monkeypatch, OIDC_GENERIC_CLIENT_ID=None)

    assert load_oidc_provider_configs() == []


def test_generic_requires_client_secret(monkeypatch):
    """An enabled provider missing its client secret fails loudly at startup"""
    _declare_generic(monkeypatch, OIDC_GENERIC_CLIENT_SECRET=None)

    with pytest.raises(RuntimeError, match="OIDC_GENERIC_CLIENT_SECRET"):
        load_oidc_provider_configs()


def test_unknown_provider_block_is_ignored(monkeypatch):
    """Only the generic slug is known, so an unrelated provider block enables nothing"""
    monkeypatch.setenv("OIDC_GITHUB_CLIENT_ID", "client-123")

    assert load_oidc_provider_configs() == []


def test_issuer_keeps_trailing_slash(monkeypatch):
    """An issuer is kept verbatim because the provider must echo it exactly"""
    _declare_generic(monkeypatch, OIDC_GENERIC_ISSUER="https://idp.test/application/o/lumina/")

    configs = load_oidc_provider_configs()

    assert configs[0].issuer == "https://idp.test/application/o/lumina/"


def test_non_https_issuer_is_rejected(monkeypatch):
    """A plain HTTP issuer is refused unless it is loopback"""
    _declare_generic(monkeypatch, OIDC_GENERIC_ISSUER="http://idp.internal")

    with pytest.raises(RuntimeError, match="must use https"):
        load_oidc_provider_configs()


def test_endpoint_hosts_are_read_as_lowercase_names(monkeypatch):
    """Allowed endpoint hosts are compared lowercased, and empty entries add nothing"""
    _declare_generic(monkeypatch, OIDC_GENERIC_ENDPOINT_HOSTS=" CDN.Example.com, ,keys.example.org ")

    configs = load_oidc_provider_configs()

    assert configs[0].endpoint_hosts == frozenset({"cdn.example.com", "keys.example.org"})


@pytest.mark.parametrize(
    "entry", ["https://cdn.example.com", "cdn.example.com:8443", "cdn.example.com/keys", "user@cdn.example.com", "cdn.example.com."]
)
def test_endpoint_host_that_is_not_a_bare_name_stops_startup(monkeypatch, entry):
    """A scheme, port, path, user name or trailing dot would suggest a check the host comparison doesn't make"""
    _declare_generic(monkeypatch, OIDC_GENERIC_ENDPOINT_HOSTS=entry)

    with pytest.raises(RuntimeError, match="OIDC_GENERIC_ENDPOINT_HOSTS must list bare host names"):
        load_oidc_provider_configs()


def test_endpoint_hosts_are_not_read_without_a_provider(monkeypatch):
    """A leftover host list cannot stop an install with single sign-on off from starting"""
    _declare_generic(monkeypatch, OIDC_GENERIC_CLIENT_ID=None, OIDC_GENERIC_ENDPOINT_HOSTS="https://cdn.example.com")

    assert load_oidc_provider_configs() == []


def test_scopes_must_include_openid(monkeypatch):
    """A scope override without openid cannot produce an ID token and is refused"""
    _declare_generic(monkeypatch, OIDC_GENERIC_SCOPES="email profile")

    with pytest.raises(RuntimeError, match="must include openid"):
        load_oidc_provider_configs()


def test_the_environment_provider_is_a_provider_whose_secret_stays_out_of_its_text(monkeypatch):
    """The generic block loads as the same kind of provider code adds, and printing it shows no secret"""
    _declare_generic(monkeypatch)

    (provider,) = load_oidc_provider_configs()

    assert isinstance(provider, SignInProvider)
    assert provider.client_secret == "secret-abc"
    assert "secret-abc" not in repr(provider)


def _example(**overrides) -> SignInProvider:
    """Return the made-up provider a test adds, with any field replaced"""
    return SignInProvider(
        **{
            "slug": "example",
            "display_name": "Example",
            "issuer": "https://id.example.test",
            "client_id": "client-1",
            "client_secret": "secret-1",
            **overrides,
        }
    )


def test_a_complete_provider_with_a_text_or_function_secret_is_accepted():
    """Both kinds of secret pass, and so do the longest slug and display name the columns hold"""
    validate_sign_in_provider(_example())
    validate_sign_in_provider(_example(client_secret=lambda: "made"))
    validate_sign_in_provider(_example(slug="a" * 50, display_name="n" * 100))


@pytest.mark.parametrize("slug", ["Example", "exa mple", "example_one", "-example", "example-", "exa--mple", "", "a" * 51])
def test_a_slug_that_is_not_lowercase_words_of_letters_and_digits_is_refused(slug):
    """A slug names the provider in a URL path, so only lowercase letters, digits and single hyphens in at most 50 characters pass"""
    with pytest.raises(RuntimeError, match=r"slug .* must be lowercase letters, digits and hyphens, at most 50 characters"):
        validate_sign_in_provider(_example(slug=slug))


@pytest.mark.parametrize("display_name", ["", "   ", "n" * 101])
def test_a_display_name_that_is_blank_or_longer_than_its_column_is_refused(display_name):
    """The display name labels the sign-in button and is stored in a column 100 wide"""
    with pytest.raises(RuntimeError, match="'example' needs a display name of at most 100 characters"):
        validate_sign_in_provider(_example(display_name=display_name))


@pytest.mark.parametrize("display_name", [" Example", "Example "])
def test_a_display_name_with_spaces_around_it_is_refused(display_name):
    """The button and the stored row show the name as given, so spaces around it are refused rather than kept"""
    with pytest.raises(RuntimeError, match="'example' display name must not start or end with spaces"):
        validate_sign_in_provider(_example(display_name=display_name))


@pytest.mark.parametrize("client_id", ["", "  "])
def test_a_blank_client_id_is_refused(client_id):
    """A provider with no client id could not sign anyone in"""
    with pytest.raises(RuntimeError, match="'example' needs a client id"):
        validate_sign_in_provider(_example(client_id=client_id))


def test_an_empty_text_secret_is_refused():
    """A provider with no secret to send could not finish a sign-in"""
    with pytest.raises(RuntimeError, match="'example' needs a client secret"):
        validate_sign_in_provider(_example(client_secret=""))


def test_an_issuer_that_is_not_https_is_refused_for_an_added_provider_too():
    """The transport rule of the environment's provider holds for every provider"""
    with pytest.raises(RuntimeError, match="'example' issuer must use https"):
        validate_sign_in_provider(_example(issuer="http://id.example.test"))


def test_scopes_without_openid_are_refused_for_an_added_provider_too():
    """Without the openid scope there is no ID token to verify"""
    with pytest.raises(RuntimeError, match="'example' scopes must include openid"):
        validate_sign_in_provider(_example(scopes="email profile"))


@pytest.mark.parametrize("mode", ["query", "form_post"])
def test_a_response_mode_the_app_takes_is_accepted(mode):
    """A provider answers by redirect or by form post"""
    validate_sign_in_provider(_example(response_mode=mode))


@pytest.mark.parametrize("mode", ["fragment", "", "FORM_POST"])
def test_any_other_response_mode_is_refused(mode):
    """Only the two modes the app can take are accepted, so a typo fails at startup instead of at the first sign-in"""
    with pytest.raises(RuntimeError, match="'example' response mode must be one of query, form_post"):
        validate_sign_in_provider(_example(response_mode=mode))


@pytest.mark.parametrize("claim", ["", "   "])
def test_an_organisation_claim_that_names_no_claim_is_refused(claim):
    """A blank name would never match a claim, so it fails at startup instead of silently storing nothing"""
    with pytest.raises(RuntimeError, match="'example' organisation claim must be the name of a claim or None"):
        validate_sign_in_provider(_example(organisation_claim=claim))


def test_an_organisation_claim_is_accepted_and_none_means_no_organisation():
    """A provider names the claim to read, or none"""
    validate_sign_in_provider(_example(organisation_claim="org"))
    validate_sign_in_provider(_example(organisation_claim=None))


@pytest.mark.parametrize("alias", ["", "  ", "https://id.example.test"])
def test_an_issuer_alias_that_is_blank_or_the_issuer_itself_is_refused(alias):
    """An alias is another spelling, so an empty one or the issuer's own spelling is a mistake"""
    with pytest.raises(RuntimeError, match="'example' issuer aliases must be other spellings of its issuer"):
        validate_sign_in_provider(_example(issuer_aliases=frozenset({alias})))


def test_an_issuer_alias_is_not_held_to_the_https_rule():
    """Some providers put their issuer in tokens without the scheme, so an alias is only compared and never visited"""
    validate_sign_in_provider(_example(issuer_aliases=frozenset({"id.example.test", "http://id.example.test"})))


@pytest.mark.parametrize("host", ["https://cdn.example.test", "cdn.example.test:8443", "cdn.example.test/keys", "CDN.example.test", ""])
def test_an_endpoint_host_that_is_not_a_bare_lowercase_name_is_refused_without_naming_a_setting(host):
    """A provider added by code has no setting to point at, so the refusal names only the provider and the host"""
    with pytest.raises(RuntimeError, match="'example' endpoint hosts must be bare lowercase host names") as refusal:
        validate_sign_in_provider(_example(endpoint_hosts=frozenset({host})))

    assert "OIDC_" not in str(refusal.value)


def test_a_provider_is_refused_without_the_app_origin(monkeypatch):
    """A provider needs the public app origin for its callback address, whether the environment or code supplies it"""
    monkeypatch.setattr(oidc, "APP_URL", "")

    with pytest.raises(RuntimeError, match="APP_URL is not set"):
        validate_sign_in_provider(_example())
