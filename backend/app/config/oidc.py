"""OIDC provider declarations read from the environment"""

import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

from app.config.env import optional_bool_env
from app.config.runtime import APP_URL
from app.schemas.limits import MAX_OIDC_SLUG_LENGTH

# The generic slug accepts any standards-compliant provider such as Authentik or Authelia,
# so an operator supplies its issuer, client credentials, and an optional display name
OIDC_GENERIC_SLUG = "generic"
OIDC_GENERIC_DEFAULT_DISPLAY_NAME = "OIDC"

# The default scope set covers exactly the claims sign-in needs: subject, email, and name
OIDC_DEFAULT_SCOPES = "openid email profile"

# How a provider returns its answer. The browser carries it to the page in the address by default, and a
# provider that posts it as a form is answered by the backend route that takes the post
OIDC_RESPONSE_MODE_QUERY = "query"
OIDC_RESPONSE_MODE_FORM_POST = "form_post"
OIDC_RESPONSE_MODES = (OIDC_RESPONSE_MODE_QUERY, OIDC_RESPONSE_MODE_FORM_POST)

# Whether onboarding a new account requires the provider to assert email_verified as true. Strict by
# default so an unverified address cannot start an account. Some self-hosted providers do not verify
# email addresses, or report them as verified without checking, so an operator using one sets this
# false to let any provider-supplied email start a sign-up. The account is created only once the link
# emailed to that address is opened and the same provider identity signs in through it, so someone
# who types an address they don't own gets no account, and the address's owner gets emails they can
# ignore, at most SIGNUP_DAILY_EMAIL_LIMIT a day. A provider sign-in is never auto-linked to an existing account by email
OIDC_REQUIRE_VERIFIED_EMAIL = optional_bool_env("OIDC_REQUIRE_VERIFIED_EMAIL", default=True)

# A sign-in roundtrip must finish within this window, covering the user authenticating at the provider
OIDC_AUTHORIZATION_REQUEST_EXPIRE_SECONDS = int(os.getenv("OIDC_AUTHORIZATION_REQUEST_EXPIRE_SECONDS", "600"))

# The onboarding token bridges a verified provider sign-in and the profile completion step, kept
# short since redoing the provider sign-in is cheap
OIDC_ONBOARDING_TOKEN_EXPIRE_SECONDS = int(os.getenv("OIDC_ONBOARDING_TOKEN_EXPIRE_SECONDS", "600"))

# The set-password authorization bridges a provider reauth and the password submit that follows,
# kept short since it is spent on the request right after re-authentication
OIDC_REAUTH_STEPUP_TOKEN_EXPIRE_SECONDS = int(os.getenv("OIDC_REAUTH_STEPUP_TOKEN_EXPIRE_SECONDS", "300"))

# A reauth step-up must prove the provider authenticated the user this recently, so a silently reused
# provider session cannot stand in for a fresh re-authentication when a passwordless account sets its
# first password. The window is verified against the ID token auth_time rather than trusting prompt=login
OIDC_REAUTH_MAX_AGE_SECONDS = 300

# A host name or IPv4 address, lowercased, as dot-separated labels of letters, digits and inner hyphens
_BARE_HOST_PATTERN = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*")

# A slug is a lowercase word or hyphenated words, since it names the provider in a URL path and in the
# environment variable names of its block
_SLUG_PATTERN = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")

# The width of the display name column on a provider row
_DISPLAY_NAME_MAX_LENGTH = 100


@dataclass(frozen=True)
class SignInProvider:
    """A single sign-in provider the app offers

    The client secret is the secret as text, or a function the app calls with no arguments at each token
    request. The endpoint hosts are the hosts besides the issuer's that the provider's discovered endpoints
    may use. The response mode is how the provider returns its answer. The issuer aliases are other spellings
    of the issuer the provider's discovery document and ID tokens may carry. The organisation claim names the
    ID token claim that places a user in an organisation of the provider, kept with the identity when it is
    created. The logo path names a PNG or WebP file of at most 64 KB that is checked when the provider is
    added and served as the provider's mark. A provider that checks access daily has the refresh token it
    issues at sign-in kept with the session, and is asked with it about once a day, as the session renews,
    whether the person still has access. Only a provider whose refresh tokens last longer than a day and
    stay valid when one is used twice can check access, since the provider refusing an expired or reused
    token ends the session
    """

    slug: str
    display_name: str
    issuer: str
    client_id: str
    client_secret: str | Callable[[], str] = field(repr=False)
    scopes: str = OIDC_DEFAULT_SCOPES
    endpoint_hosts: frozenset[str] = frozenset()
    response_mode: str = OIDC_RESPONSE_MODE_QUERY
    issuer_aliases: frozenset[str] = frozenset()
    organisation_claim: str | None = None
    logo_path: Path | None = None
    checks_access_daily: bool = False


def _oidc_env_key(slug: str, field: str) -> str:
    """Return the environment variable name for one field of a provider block"""
    return f"OIDC_{slug.upper().replace('-', '_')}_{field}"


def _validate_oidc_issuer(slug: str, issuer: str) -> str:
    """Return the issuer URL after enforcing the transport policy

    Every discovery, token, and key fetch trusts this origin, so HTTPS is required, with
    plain HTTP allowed only for loopback development providers. The value is kept exactly
    as configured because the provider must echo it verbatim in discovery and every ID
    token, and some providers such as Authentik publish issuers with a trailing slash

    Args:
        slug: Provider the issuer belongs to, named in the failure message
        issuer: Issuer URL as configured

    Returns:
        The issuer exactly as configured

    Raises:
        RuntimeError: The issuer is not HTTPS or loopback HTTP
    """
    parsed_issuer = urlparse(issuer)
    is_loopback_http = parsed_issuer.scheme == "http" and parsed_issuer.hostname in ("localhost", "127.0.0.1")
    if parsed_issuer.scheme != "https" and not is_loopback_http:
        raise RuntimeError(f"OIDC provider {slug!r} issuer must use https: {issuer!r}")
    return issuer


def _parse_oidc_endpoint_hosts(slug: str, value: str) -> frozenset[str]:
    """Return the extra hosts a provider's discovered endpoints may use, lowercased

    The discovery document's endpoints must sit on the issuer's host or one of these, so a
    provider publishing its keys or user info elsewhere names that host here. Only bare host
    names are accepted, since a scheme, port or path would suggest a narrower check than the
    host comparison actually made

    Args:
        slug: Provider the list belongs to, named in the failure message
        value: Comma-separated host names as configured

    Returns:
        The allowed host names

    Raises:
        RuntimeError: An entry is not a bare host name
    """
    hosts = set()
    for entry in value.split(","):
        host = entry.strip().lower()
        if not host:
            continue
        if not _BARE_HOST_PATTERN.fullmatch(host):
            raise RuntimeError(f"{_oidc_env_key(slug, 'ENDPOINT_HOSTS')} must list bare host names such as auth.example.com: {entry.strip()!r}")
        hosts.add(host)
    return frozenset(hosts)


def validate_sign_in_provider(provider: SignInProvider) -> None:
    """Refuse a provider the app cannot sign in with, naming its slug

    Applies to the provider the environment turns on and to every provider added by code, so both
    meet the same rules. The issuer must pass the transport policy, and every endpoint host must be a bare
    host name, since a provider's endpoints are only called or visited on those hosts

    Args:
        provider: The provider to check

    Raises:
        RuntimeError: A field is missing or does not hold what sign-in needs
    """
    slug = provider.slug
    if not _SLUG_PATTERN.fullmatch(slug) or len(slug) > MAX_OIDC_SLUG_LENGTH:
        raise RuntimeError(
            f"OIDC provider slug {slug!r} must be lowercase letters, digits and hyphens, at most {MAX_OIDC_SLUG_LENGTH} characters"
        )
    display_name = provider.display_name
    if not display_name.strip() or len(display_name) > _DISPLAY_NAME_MAX_LENGTH:
        raise RuntimeError(f"OIDC provider {slug!r} needs a display name of at most {_DISPLAY_NAME_MAX_LENGTH} characters")
    if display_name != display_name.strip():
        raise RuntimeError(f"OIDC provider {slug!r} display name must not start or end with spaces: {display_name!r}")
    if not provider.client_id.strip():
        raise RuntimeError(f"OIDC provider {slug!r} needs a client id")
    if not callable(provider.client_secret) and not provider.client_secret:
        raise RuntimeError(f"OIDC provider {slug!r} needs a client secret")

    # The callback URL the provider redirects to is derived from the public app origin,
    # so sign-in cannot work without one
    if not APP_URL:
        raise RuntimeError("An OIDC provider is configured but APP_URL is not set")

    _validate_oidc_issuer(slug, provider.issuer)
    if "openid" not in provider.scopes.split():
        raise RuntimeError(f"OIDC provider {slug!r} scopes must include openid: {provider.scopes!r}")
    if provider.response_mode not in OIDC_RESPONSE_MODES:
        raise RuntimeError(f"OIDC provider {slug!r} response mode must be one of {', '.join(OIDC_RESPONSE_MODES)}: {provider.response_mode!r}")
    if provider.organisation_claim is not None and not provider.organisation_claim.strip():
        raise RuntimeError(f"OIDC provider {slug!r} organisation claim must be the name of a claim or None")
    for alias in provider.issuer_aliases:
        if not alias.strip() or alias == provider.issuer:
            raise RuntimeError(f"OIDC provider {slug!r} issuer aliases must be other spellings of its issuer: {alias!r}")
    for host in provider.endpoint_hosts:
        if not _BARE_HOST_PATTERN.fullmatch(host):
            raise RuntimeError(f"OIDC provider {slug!r} endpoint hosts must be bare lowercase host names such as auth.example.com: {host!r}")


def load_oidc_provider_configs() -> list[SignInProvider]:
    """Return the OIDC providers configured through their environment blocks

    A provider is enabled the moment its OIDC_<SLUG>_CLIENT_ID is set, and its remaining required
    variables are then validated so a half-configured provider fails at startup rather than being
    silently skipped. The environment turns on only the generic slug, which any standards-compliant
    provider is configured through

    Returns:
        The enabled provider declarations

    Raises:
        RuntimeError: An enabled provider is missing a required field or carries an invalid value
    """
    slug = OIDC_GENERIC_SLUG

    # The client id doubles as the enable switch, so an unset one leaves sign-in off without an error
    client_id = os.getenv(_oidc_env_key(slug, "CLIENT_ID"), "").strip()
    if not client_id:
        return []

    issuer = os.getenv(_oidc_env_key(slug, "ISSUER"), "").strip()
    if not issuer:
        raise RuntimeError(f"Missing required environment variable: {_oidc_env_key(slug, 'ISSUER')}")

    client_secret = os.getenv(_oidc_env_key(slug, "CLIENT_SECRET"), "")
    if not client_secret:
        raise RuntimeError(f"Missing required environment variable: {_oidc_env_key(slug, 'CLIENT_SECRET')}")

    provider = SignInProvider(
        slug=slug,
        display_name=os.getenv(_oidc_env_key(slug, "DISPLAY_NAME"), "").strip() or OIDC_GENERIC_DEFAULT_DISPLAY_NAME,
        issuer=issuer,
        client_id=client_id,
        client_secret=client_secret,
        scopes=os.getenv(_oidc_env_key(slug, "SCOPES"), "").strip() or OIDC_DEFAULT_SCOPES,
        endpoint_hosts=_parse_oidc_endpoint_hosts(slug, os.getenv(_oidc_env_key(slug, "ENDPOINT_HOSTS"), "")),
    )
    validate_sign_in_provider(provider)
    return [provider]


OIDC_PROVIDER_CONFIGS = load_oidc_provider_configs()

OIDC_ENDPOINT_HOSTS_VARIABLE = _oidc_env_key(OIDC_GENERIC_SLUG, "ENDPOINT_HOSTS")
