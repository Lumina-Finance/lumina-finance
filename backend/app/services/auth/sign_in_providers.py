"""The sign-in providers this process offers: the one the environment turns on and those added by code built on the app"""

from sqlalchemy import ColumnElement

from app.config.oidc import OIDC_ENDPOINT_HOSTS_VARIABLE, OIDC_PROVIDER_CONFIGS, SignInProvider, validate_sign_in_provider
from app.models.oidc import OidcIdentity, OidcProvider
from app.services.auth.provider_logo import ProviderLogo, read_provider_logo

# Whether a linked identity was made under the issuer its provider has now, the only kind that can sign in.
# The query using it must join the identity's provider
IS_UNDER_CURRENT_ISSUER = OidcIdentity.issuer == OidcProvider.issuer

_added: dict[str, SignInProvider] = {}

# The checked logos of the added providers that have one, by slug
_logos: dict[str, ProviderLogo] = {}

# Set once the provider rows are seeded, after which the registry takes no more providers
_is_sealed = False

# What the endpoint-host refusal calls the list of hosts a provider may use, when no setting names it
_ENDPOINT_HOSTS_WITHOUT_SETTING = "its endpoint hosts"


def add_sign_in_provider(provider: SignInProvider) -> None:
    """Add a provider to the ones the app offers

    Call it before `sync_sign_in_providers` runs, in every process that serves requests, with the same
    providers in each. A provider is refused when its fields are invalid or its slug or issuer is already
    registered, including the one the environment turns on

    Args:
        provider: The provider to add

    Raises:
        RuntimeError: The provider is invalid, its slug or issuer is already registered, or the
            providers have already been seeded
    """
    if _is_sealed:
        raise RuntimeError(f"Sign-in provider {provider.slug!r} was added after the providers were seeded")
    validate_sign_in_provider(provider)
    for registered in registered_providers():
        if registered.slug == provider.slug:
            raise RuntimeError(f"A sign-in provider with the slug {provider.slug!r} is already registered")

        # A token's issuer must name one provider, so no spelling of one provider's issuer may be another's
        clashes = ({provider.issuer} | provider.issuer_aliases) & ({registered.issuer} | registered.issuer_aliases)
        if clashes:
            raise RuntimeError(
                f"Sign-in provider {provider.slug!r} has an issuer or alias of {registered.slug!r}, which is already registered: "
                f"{sorted(clashes)[0]!r}"
            )

    # Read last, so a provider with a bad logo registers nothing, and held from here so no request reads the file
    if provider.logo_path is not None:
        _logos[provider.slug] = read_provider_logo(provider.slug, provider.logo_path)
    _added[provider.slug] = provider


def logo_for(slug: str) -> ProviderLogo | None:
    """Return the checked logo of a provider added with one, or None"""
    return _logos.get(slug)


def logo_url_for(slug: str) -> str | None:
    """Return the address of a provider's logo, relative to the API root, or None when it has none

    The address carries the logo's version, so a changed logo is fetched afresh while an unchanged one stays cached
    """
    logo = logo_for(slug)
    return None if logo is None else f"/auth/oidc/providers/{slug}/logo?v={logo.version}"


def registered_providers() -> list[SignInProvider]:
    """Return every registered provider, the environment's first"""
    return [*OIDC_PROVIDER_CONFIGS, *_added.values()]


def seal_sign_in_providers() -> list[SignInProvider]:
    """Stop taking providers and return the registered ones, for seeding the provider rows"""
    global _is_sealed
    _is_sealed = True
    return registered_providers()


def definition_for(row: OidcProvider) -> SignInProvider | None:
    """Return the registered provider a stored row belongs to, or None when this process has none for its slug

    A row with no registered provider is unknown to the app, and its stored values are never used in their place
    """
    return next((provider for provider in registered_providers() if provider.slug == row.slug), None)


def identity_can_sign_in() -> ColumnElement[bool]:
    """Return the condition a linked identity meets while it can sign in

    A link signs in only through a provider the install offers, under the issuer it has now. A provider the
    install stopped offering keeps its disabled row and its links, so offering it again brings them back.
    The query using it must join the identity's provider, and the registered providers are read when it is called

    Returns:
        SQL condition for an identity whose provider is registered and enabled under the identity's issuer
    """
    registered_slugs = [provider.slug for provider in registered_providers()]
    return IS_UNDER_CURRENT_ISSUER & OidcProvider.enabled & OidcProvider.slug.in_(registered_slugs)


def provider_with_issuer(issuer: str) -> SignInProvider | None:
    """Return the registered provider that has the issuer as its own or as one of its aliases, or None for an unknown one"""
    return next((provider for provider in registered_providers() if issuer == provider.issuer or issuer in provider.issuer_aliases), None)


def endpoint_hosts_for(issuer: str) -> frozenset[str]:
    """Return the hosts besides the issuer's that a registered issuer's discovered endpoints may use, none for an unknown issuer"""
    return next((provider.endpoint_hosts for provider in registered_providers() if provider.issuer == issuer), frozenset())


def endpoint_hosts_setting_for(issuer: str) -> str:
    """Return what a refusal calls the list of hosts for an issuer, the setting for the environment's provider"""
    if any(provider.issuer == issuer for provider in OIDC_PROVIDER_CONFIGS):
        return OIDC_ENDPOINT_HOSTS_VARIABLE
    return _ENDPOINT_HOSTS_WITHOUT_SETTING
