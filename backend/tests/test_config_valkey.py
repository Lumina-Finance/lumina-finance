"""The ValKey address and cluster setting are read once at import, so each case starts its own interpreter

The child gets VALKEY_URL and VALKEY_CLUSTER set or removed explicitly, because the parent carries the
test environment and the app's load_dotenv never overrides a key already present
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND_DIR = Path(__file__).resolve().parents[1]

_PRINT_URL_SCRIPT = "from app.config.valkey import VALKEY_URL; print(repr(VALKEY_URL))"
_PRINT_CLUSTER_SCRIPT = "from app.config.valkey import VALKEY_CLUSTER; print(repr(VALKEY_CLUSTER))"

_PASSWORD = "s3cret-password"


def _read_url_setting(value: str | None, *, cluster: str | None = None, script: str = _PRINT_URL_SCRIPT) -> subprocess.CompletedProcess[str]:
    """Import the settings in a clean interpreter, with VALKEY_URL and VALKEY_CLUSTER removed when their values are None"""
    environment = {key: setting for key, setting in os.environ.items() if key not in {"VALKEY_URL", "VALKEY_CLUSTER"}}
    if value is not None:
        environment["VALKEY_URL"] = value
    if cluster is not None:
        environment["VALKEY_CLUSTER"] = cluster

    return subprocess.run(  # noqa: S603
        [sys.executable, "-c", script],
        cwd=_BACKEND_DIR,
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize("value", [None, "", "   "], ids=["unset", "blank", "spaces"])
def test_valkey_url_unset_or_blank_runs_without_a_cache(value):
    """Leaving the address out, or clearing it in Compose, turns the cache off instead of failing start-up"""
    completed = _read_url_setting(value)

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip() == "None"


@pytest.mark.parametrize(
    "value",
    [
        "valkeys://cache.example.test:6380/3",
        "valkey://valkey",
        "unix:///var/run/valkey.sock",
        "  valkey://valkey:6379  ",
    ],
    ids=["port-and-database", "no-port", "socket", "spaces"],
)
def test_valkey_url_accepts_the_addresses_the_client_connects_to(value):
    """Each form the client's URL parser takes starts the server, with the surrounding spaces dropped"""
    completed = _read_url_setting(value)

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip() == repr(value.strip())


@pytest.mark.parametrize(
    "value",
    [
        "http://valkey:6379",
        "valkey:6379",
        "valkey://",
        "valkey://valkey:0",
        "valkey://valkey:70000",
        "valkey://valkey:port",
        "valkey://valkey:6379/cache",
        "valkey://valkey:6379/0?socket_timeout=60",
        "valkey://valkey:6379/0#fragment",
        "unix://",
    ],
)
def test_valkey_url_refuses_an_address_the_client_cannot_use(value):
    """A mistyped address stops start-up at once instead of silently running without the cache"""
    completed = _read_url_setting(value)

    assert completed.returncode != 0
    assert "Invalid VALKEY_URL" in completed.stderr


def test_valkey_url_error_never_prints_the_password():
    """A refused address that carries a password does not leak it into the start-up log"""
    completed = _read_url_setting(f"http://:{_PASSWORD}@valkey:6379")

    assert completed.returncode != 0
    assert "Invalid VALKEY_URL" in completed.stderr
    assert _PASSWORD not in completed.stderr
    assert _PASSWORD not in completed.stdout


@pytest.mark.parametrize("cluster", [None, "", "  ", "false", "FALSE"], ids=["unset", "blank", "spaces", "false", "upper-case-false"])
def test_cluster_mode_is_off_unless_set_and_leaves_the_address_as_it_was(cluster):
    """An install that does not turn cluster mode on keeps its address, a socket here that cluster mode would refuse"""
    address = "unix:///var/run/valkey.sock"
    setting = _read_url_setting(address, cluster=cluster, script=_PRINT_CLUSTER_SCRIPT)
    url = _read_url_setting(address, cluster=cluster)

    assert setting.returncode == 0, setting.stderr
    assert setting.stdout.strip() == "False"
    assert url.returncode == 0, url.stderr
    assert url.stdout.strip() == repr(address)


@pytest.mark.parametrize(
    "value", ["valkeys://cache.example.test:6380", "rediss://:pass@cache.example.test:6380/0", "valkeys://cache.example.test"]
)
def test_cluster_mode_accepts_an_address_over_tls(value):
    """Cluster mode turns on with each TLS address form the client's parser takes, with or without database 0"""
    completed = _read_url_setting(value, cluster="true", script=_PRINT_CLUSTER_SCRIPT)

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip() == "True"


@pytest.mark.parametrize(
    ("value", "cluster", "refusal"),
    [
        ("unix:///var/run/valkey.sock", "true", "VALKEY_CLUSTER needs a TLS address"),
        ("valkey://cache.example.test:6379", "true", "VALKEY_CLUSTER needs a TLS address"),
        ("redis://cache.example.test:6379", "true", "VALKEY_CLUSTER needs a TLS address"),
        ("valkeys://cache.example.test:6380/3", "true", "VALKEY_CLUSTER does not support a database number"),
        (None, "true", "VALKEY_CLUSTER is true, so VALKEY_URL must name the server"),
        ("valkeys://cache.example.test:6380", "yes", "Invalid VALKEY_CLUSTER"),
    ],
    ids=["socket", "plain", "plain-redis", "database", "no-address", "not-a-boolean"],
)
def test_cluster_mode_refuses_a_setting_it_cannot_use_and_the_message_never_holds_the_address(value, cluster, refusal):
    """A combination cluster mode cannot connect with stops start-up with a message saying why"""
    completed = _read_url_setting(value and value.replace("://", f"://:{_PASSWORD}@"), cluster=cluster, script=_PRINT_CLUSTER_SCRIPT)

    assert completed.returncode != 0
    assert refusal in completed.stderr
    assert _PASSWORD not in completed.stderr
