"""SimpleFIN settings tests

Guards the servers SimpleFIN requests may reach, only SimpleFIN Bridge's two, the testing-only origin,
which has to accept plain HTTP for the fake SimpleFIN Bridge and refuse anything beyond an origin, and
the daily request cap SimpleFIN Bridge expects to be kept
"""

import importlib

import pytest

from app.config.bank_sync import read_test_origin_setting
from app.services.bank_sync.providers.simplefin import config as simplefin_config


def test_simplefin_requests_may_reach_only_simplefin_bridges_two_servers():
    """No other server is allowed, since a setup token the user pastes chooses the server a claim reaches"""
    assert simplefin_config.SIMPLEFIN_ORIGINS == ["https://beta-bridge.simplefin.org", "https://bridge.simplefin.org"]


def test_simplefin_test_origin_may_use_plain_http(monkeypatch):
    """The fake SimpleFIN Bridge in development and CI is served over plain HTTP"""
    monkeypatch.setenv("BANK_SYNC_SIMPLEFIN_TEST_ORIGIN", "http://fake-bridge:8080")

    assert read_test_origin_setting(simplefin_config.TEST_ORIGIN_KEY) == "http://fake-bridge:8080"


@pytest.mark.parametrize(
    "origin",
    [
        "http://user:secret@fake-bridge:8080",
        "http://fake-bridge:8080/simplefin",
        "http://fake-bridge:8080?next=internal",
        "http://fake-bridge:8080#accounts",
        "http://",
        "ftp://fake-bridge:8080",
    ],
    ids=["user-info", "path", "query", "fragment", "no-host", "ftp"],
)
def test_simplefin_test_origin_beyond_an_origin_is_refused_at_start(monkeypatch, origin):
    """The app refuses to start rather than guessing which part of the value was meant"""
    monkeypatch.setenv("BANK_SYNC_SIMPLEFIN_TEST_ORIGIN", origin)

    with pytest.raises(RuntimeError, match="Invalid BANK_SYNC_SIMPLEFIN_TEST_ORIGIN"):
        read_test_origin_setting(simplefin_config.TEST_ORIGIN_KEY)


def test_the_daily_request_cap_simplefin_reads_defaults_to_24_and_is_refused_over_it(monkeypatch):
    """SimpleFIN Bridge expects 24 requests a day and can disable a token past it, so 24 is the default and 25 stops the app starting"""
    key = "BANK_SYNC_SIMPLEFIN_DAILY_REQUESTS"
    try:
        monkeypatch.delenv(key, raising=False)
        assert importlib.reload(simplefin_config).SIMPLEFIN_DAILY_REQUESTS == 24
        monkeypatch.setenv(key, "25")
        with pytest.raises(RuntimeError, match=f"Invalid {key}"):
            importlib.reload(simplefin_config)
        monkeypatch.setenv(key, "24")
        assert importlib.reload(simplefin_config).SIMPLEFIN_DAILY_REQUESTS == 24
    finally:
        monkeypatch.delenv(key, raising=False)
        importlib.reload(simplefin_config)
