"""ValKey cache connection settings"""

import os
from urllib.parse import urlsplit

from app.config.env import optional_bool_env

# The schemes the client's URL parser accepts. redis and rediss are its names for the same
# protocol, so the person running the server moving from another cache can keep the address they already have
_NETWORK_SCHEMES = ("valkey", "valkeys", "redis", "rediss")
_SOCKET_SCHEME = "unix"

# The schemes that wrap the connection in TLS. Cluster mode requires one of them
_TLS_SCHEMES = ("valkeys", "rediss")

_HIGHEST_PORT = 65535


def _is_valid_valkey_url(url: str) -> bool:
    """Return whether a URL names a ValKey server the client can connect to

    A query string is refused because the client would let it override the timeouts the store
    sets, and a fragment because the client ignores it, so neither does what the person running the server meant

    Args:
        url: The stripped, non-blank setting

    Returns:
        Whether the scheme, address, port, database number and shape are all acceptable
    """
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False

    if parts.query or parts.fragment:
        return False
    if parts.scheme == _SOCKET_SCHEME:
        return bool(parts.path)
    if parts.scheme not in _NETWORK_SCHEMES or not parts.hostname:
        return False
    if port is not None and not 1 <= port <= _HIGHEST_PORT:
        return False

    # The path, when present, is the database number
    database = parts.path.removeprefix("/")
    return database == "" or database.isdecimal()


def _read_valkey_url() -> str | None:
    """Return the configured ValKey address, or None when the cache is off

    Raises:
        RuntimeError: The value is set but not a usable address. The message leaves the value
            out, since a URL can carry the server's password
    """
    value = os.getenv("VALKEY_URL", "").strip()
    if not value:
        return None
    if not _is_valid_valkey_url(value):
        raise RuntimeError(
            "Invalid VALKEY_URL. Use valkey://host:port, valkeys://host:port for TLS or unix:///path, "
            "or leave it blank to run without the cache"
        )
    return value


def _read_valkey_cluster(url: str | None) -> bool:
    """Return whether to connect with the cluster protocol

    Args:
        url: The configured address, already checked, or None when the cache is off

    Returns:
        Whether the setting is on

    Raises:
        RuntimeError: Cluster mode is on without an address, or with one it cannot use. The message
            leaves the address out, since it can carry the server's password
    """
    if not optional_bool_env("VALKEY_CLUSTER", default=False):
        return False
    if url is None:
        raise RuntimeError("VALKEY_CLUSTER is true, so VALKEY_URL must name the server. Set VALKEY_CLUSTER to false to run without the cache")

    parts = urlsplit(url)
    if parts.scheme not in _TLS_SCHEMES:
        raise RuntimeError(
            "VALKEY_CLUSTER needs a TLS address such as valkeys://host:port, so a unix:// or plain valkey:// address cannot be used"
        )
    # A cluster has only database 0
    if parts.path.removeprefix("/").strip("0"):
        raise RuntimeError("VALKEY_CLUSTER does not support a database number in VALKEY_URL, since a cluster has only database 0")
    return True


# None runs the server without a cache, asking the exchange rate provider on every read
VALKEY_URL = _read_valkey_url()

# True connects with the cluster protocol over TLS, as a server that spreads its keys over several machines needs
VALKEY_CLUSTER = _read_valkey_cluster(VALKEY_URL)
