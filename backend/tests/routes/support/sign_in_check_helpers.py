"""Sign-in check helpers: install a check for one test and read back every account it was asked about"""

import uuid
from collections.abc import Awaitable, Callable

import pytest

from app import sign_in_check_hook
from app.allowance_hook import Refusal
from app.sign_in_check_hook import SignInAttempt

PAUSED = Refusal("This account is paused. Please try again later.")


def install_sign_in_check(monkeypatch: pytest.MonkeyPatch, answer: Callable[[uuid.UUID], Awaitable[object]]) -> list[SignInAttempt]:
    """Install a check for this test alone and return the attempts it is asked about, in order

    Args:
        monkeypatch: The test's monkeypatch, which removes the check when the test ends
        answer: Async function given the account's id, whose result the check returns
    """
    asked: list[SignInAttempt] = []

    async def check(attempt: SignInAttempt):
        asked.append(attempt)
        return await answer(attempt.user_id)

    monkeypatch.setattr(sign_in_check_hook, "_check", check)
    return asked


async def refuse_everyone(user_id: uuid.UUID) -> Refusal:
    """Answer for a check that refuses every account"""
    return PAUSED


async def allow_everyone(user_id: uuid.UUID) -> None:
    """Answer for a check that allows every account"""
    return None
