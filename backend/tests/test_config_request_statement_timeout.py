"""The request statement cap is read once at import, so each case starts its own interpreter

The parent carries the test environment and the app's load_dotenv never overrides a key already
present, so the child gets the setting set or removed explicitly
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND_DIR = Path(__file__).resolve().parents[1]

_SETTING = "REQUEST_STATEMENT_TIMEOUT_SECONDS"

_PRINT_CAP_SCRIPT = "from app.config.database import REQUEST_STATEMENT_TIMEOUT_SECONDS; print(REQUEST_STATEMENT_TIMEOUT_SECONDS)"


def _start(value: str | None) -> subprocess.CompletedProcess[str]:
    """Run the script in a clean interpreter with the setting given, or removed when None"""
    environment = {key: current for key, current in os.environ.items() if key != _SETTING}
    if value is not None:
        environment[_SETTING] = value
    return subprocess.run(  # noqa: S603
        [sys.executable, "-c", _PRINT_CAP_SCRIPT],
        cwd=_BACKEND_DIR,
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize(("value", "cap"), [(None, 60), ("", 60), ("  ", 60), ("25", 25), ("1", 1), ("60", 60)])
def test_the_cap_is_the_roles_limit_unless_set_to_a_whole_number_of_seconds_up_to_it(value, cap):
    """An install that sets nothing, or clears the setting in Compose, keeps the role's 60 seconds"""
    completed = _start(value)

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip() == str(cap)


@pytest.mark.parametrize("value", ["0", "-5", "2.5", "ten", "25s"])
def test_a_value_that_is_not_a_whole_number_above_zero_stops_the_server_starting(value):
    """The message names the setting, the value and the numbers it may be"""
    completed = _start(value)

    assert completed.returncode != 0
    assert f"Invalid {_SETTING} {value!r}. It must be a whole number from 1 to 60" in completed.stderr


@pytest.mark.parametrize("value", ["61", "90"])
def test_a_cap_above_the_roles_limit_stops_the_server_starting(value):
    """A cap above the role's 60 seconds would never take effect, since the database stops the statement first"""
    completed = _start(value)

    assert completed.returncode != 0
    assert f"Invalid {_SETTING} {value!r}. It must be a whole number from 1 to 60" in completed.stderr
