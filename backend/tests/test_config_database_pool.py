"""The pool settings are read once at import, so each case starts its own interpreter

The child gets the three pool settings set or removed explicitly, because the parent carries the test
environment and the app's load_dotenv never overrides a key already present
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND_DIR = Path(__file__).resolve().parents[1]

_POOL_SETTINGS = ("DB_POOL_SIZE", "DB_POOL_MAX_OVERFLOW", "DB_POOL_TIMEOUT_SECONDS")

# Prints the pool of the engine requests run on beside the pool of an engine built with no pool
# arguments at all. That second pool is the one SQLAlchemy gives anyone who sets nothing. The engines
# only hold their settings, so nothing connects
_POOL_FIGURES_SCRIPT = """
import json
from sqlalchemy.ext.asyncio import create_async_engine
from app.database import engine


def figures(pool):
    return {"size": pool.size(), "overflow": pool._max_overflow, "timeout": pool.timeout()}


print(json.dumps({"served": figures(engine.pool), "sqlalchemy": figures(create_async_engine(str(engine.url)).pool)}))
"""

_IMPORT_SETTINGS_SCRIPT = "import app.config.database"


def _start(script: str, settings: dict[str, str]) -> subprocess.CompletedProcess[str]:
    """Run the script in a clean interpreter with the pool settings given, and every other one removed"""
    environment = {key: value for key, value in os.environ.items() if key not in _POOL_SETTINGS}
    return subprocess.run(  # noqa: S603
        [sys.executable, "-c", script],
        cwd=_BACKEND_DIR,
        env={**environment, **settings},
        check=False,
        capture_output=True,
        text=True,
    )


def _pool_figures(settings: dict[str, str]) -> dict[str, dict[str, float]]:
    """Return the figures the script prints, failing with the child's output when it did not start"""
    completed = _start(_POOL_FIGURES_SCRIPT, settings)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    return json.loads(completed.stdout)


@pytest.mark.parametrize("settings", [{}, {name: "" for name in _POOL_SETTINGS}], ids=["unset", "blank"])
def test_pool_with_no_settings_is_the_pool_sqlalchemy_gives_by_default(settings):
    """A server that sets nothing, or clears the settings in Compose, keeps the limits it always had"""
    figures = _pool_figures(settings)

    assert figures["served"] == figures["sqlalchemy"]


def test_each_pool_setting_reaches_the_pool_requests_run_on():
    """Three different values show none is passed in place of another"""
    figures = _pool_figures({"DB_POOL_SIZE": "7", "DB_POOL_MAX_OVERFLOW": "3", "DB_POOL_TIMEOUT_SECONDS": "11"})

    assert figures["served"] == {"size": 7, "overflow": 3, "timeout": 11}


def test_the_smallest_pool_is_one_connection_with_no_extra_and_a_wait_of_one_second():
    """Zero extra connections caps the pool at its size, and every other count starts at one"""
    figures = _pool_figures({"DB_POOL_SIZE": "1", "DB_POOL_MAX_OVERFLOW": "0", "DB_POOL_TIMEOUT_SECONDS": "1"})

    assert figures["served"] == {"size": 1, "overflow": 0, "timeout": 1}


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("DB_POOL_SIZE", "0"),
        ("DB_POOL_MAX_OVERFLOW", "-1"),
        ("DB_POOL_TIMEOUT_SECONDS", "0"),
    ],
)
def test_a_pool_setting_below_its_smallest_count_stops_the_server_starting(name, value):
    """Each setting reads through the shared count reader, which tests text and fractions, so this holds each one's own smallest count"""
    completed = _start(_IMPORT_SETTINGS_SCRIPT, {name: value})

    assert completed.returncode != 0
    assert f"Invalid {name} {value!r}. It must be a whole number" in completed.stderr
