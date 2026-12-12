"""Bank sync settings, and the readers each bank provider reads its own settings through"""

import os
from dataclasses import dataclass

import httpx

from app.config.env import optional_bool_env, read_count_setting

# Jobs the worker runs at once unless the environment sets another number, so one slow bank
# doesn't hold up every other connection's sync
_DEFAULT_WORKER_CONCURRENCY = 2


@dataclass(frozen=True)
class ProviderSettings:
    """A bank provider's deployment switches"""

    # Whether the provider is available at all
    enabled: bool

    # Whether new connections may be made with it. Withdrawing the offer leaves existing
    # connections syncing, linking, reconnecting and disconnecting as before
    offered: bool


def provider_setting_key(provider_id: str, name: str) -> str:
    """Return the environment variable holding one of a provider's settings, such as BANK_SYNC_<ID>_ENABLED"""
    return f"BANK_SYNC_{provider_id.upper()}_{name}"


def read_provider_settings(provider_id: str) -> ProviderSettings:
    """Return a provider's switches, each on unless the environment turns it off

    Raises:
        RuntimeError: A switch is set to something other than true or false
    """
    return ProviderSettings(
        enabled=optional_bool_env(provider_setting_key(provider_id, "ENABLED"), True),
        offered=optional_bool_env(provider_setting_key(provider_id, "OFFERED"), True),
    )


def read_test_origin_setting(key: str) -> str | None:
    """Return a testing-only origin, or None when it is unset. The origin may use plain HTTP

    Parsed with httpx, the same parser the requests go out through, so the check and the
    request can't read one value two ways

    Raises:
        RuntimeError: The value is not an HTTP or HTTPS origin, or carries more than a scheme, host and port
    """
    value = os.getenv(key, "").strip()
    if not value:
        return None

    try:
        url = httpx.URL(value)
    except httpx.InvalidURL:
        url = None

    is_origin = (
        url is not None
        and url.scheme in ("http", "https")
        and bool(url.host)
        and not url.userinfo
        and url.path in ("", "/")
        and not url.query
        and not url.fragment
    )
    if not is_origin:
        raise RuntimeError(f"Invalid {key} {value!r}. It must be http://host or https://host, with an optional port")
    return value


# How many jobs the worker runs at once, each on a different connection
BANK_SYNC_WORKER_CONCURRENCY = read_count_setting("BANK_SYNC_WORKER_CONCURRENCY", _DEFAULT_WORKER_CONCURRENCY)
