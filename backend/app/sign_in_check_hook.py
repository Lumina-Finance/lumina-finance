"""A supported point to check each sign-in and token refresh

Code built on the app installs one check with set_sign_in_check. Every sign-in, by password, passkey or a
sign-in provider and after any second factor, and every token refresh asks the check before a session
starts or renews. With no check installed, everyone may sign in
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from app.allowance_hook import Refusal

# How long a check may take before the sign-in fails without its answer, the same limit as the sign-up
# check. A check may ask an outside service, and a person signing in waits on it for as long
SIGN_IN_CHECK_TIMEOUT_SECONDS = 10


@dataclass(frozen=True)
class SignInAttempt:
    """What a check is told about a sign-in or refresh

    Attributes:
        user_id: The account signing in or renewing its session
    """

    user_id: uuid.UUID


SignInCheck = Callable[[SignInAttempt], Awaitable[Refusal | None]]

_check: SignInCheck | None = None


def set_sign_in_check(check: SignInCheck) -> None:
    """Install the check every sign-in and token refresh asks, replacing any installed before

    Args:
        check: Async function taking the attempt and returning None to allow it or a Refusal to refuse
            it. A refused sign-in answers 403 with the reason and starts no session. A refused refresh
            answers 403 with the reason and ends that session once its access token runs out. An error
            it raises or an answer taking longer than SIGN_IN_CHECK_TIMEOUT_SECONDS fails the sign-in or
            refresh as any server fault does, and no session starts or renews
    """
    global _check
    _check = check


async def find_sign_in_refusal(user_id: uuid.UUID) -> Refusal | None:
    """Ask the installed check, and return its refusal, or None when it allows or none is installed

    Callers ask before taking any database lock, since the check may wait on an outside service

    Args:
        user_id: The account signing in or renewing its session

    Raises:
        TimeoutError: The check took longer than SIGN_IN_CHECK_TIMEOUT_SECONDS
        TypeError: The check answered with something other than None or a Refusal
        ValueError: The check refused with no sentence for the person to read
    """
    check = _check
    if check is None:
        return None

    # An error the check raises is left to propagate, so a check that fails never lets anyone in
    async with asyncio.timeout(SIGN_IN_CHECK_TIMEOUT_SECONDS):
        answer = await check(SignInAttempt(user_id=user_id))
    if answer is not None and not isinstance(answer, Refusal):
        raise TypeError(f"The sign-in check answered with a value of type {type(answer).__name__}, not None or a Refusal")
    if answer is not None and not (isinstance(answer.reason, str) and answer.reason.strip()):
        # The person is shown the reason as it is, so a refusal with no sentence would sign them out
        # without a word
        raise ValueError("The sign-in check refused with no sentence")
    return answer
