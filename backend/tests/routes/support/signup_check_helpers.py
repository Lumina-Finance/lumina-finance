"""Sign-up check helpers: install a check for one test and read back every attempt it was asked about"""

from collections.abc import Awaitable, Callable

import pytest

from app import signup_check_hook
from app.signup_check_hook import SignupAttempt


def install_signup_check(monkeypatch: pytest.MonkeyPatch, answer: Callable[[str], Awaitable[object]]) -> list[SignupAttempt]:
    """Install a check for this test alone and return the attempts it is asked about, in order

    Args:
        monkeypatch: The test's monkeypatch, which removes the check when the test ends
        answer: Async function given the attempt's address, whose result the check returns
    """
    asked: list[SignupAttempt] = []

    async def check(attempt: SignupAttempt):
        asked.append(attempt)
        return await answer(attempt.email)

    monkeypatch.setattr(signup_check_hook, "_check", check)
    return asked


async def allow_every_address(email: str) -> bool:
    """Answer for a check that allows every address"""
    return True


async def refuse_every_address(email: str) -> bool:
    """Answer for a check that refuses every address"""
    return False
