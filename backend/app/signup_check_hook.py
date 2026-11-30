"""A place for code that decides who may sign up to plug in

Code installs one check with set_signup_check. Every sign-up request, every first sign-in through a
sign-in provider and every email change asks the check before any email goes out or any onboarding
starts, and tells it which of the three it is. With no check installed, everyone may sign up
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum

logger = logging.getLogger(__name__)

# How long a check may take before the attempt is refused. A check may ask an outside service, and a
# request waiting on one that stalled would hold its place in the server for as long
SIGNUP_CHECK_TIMEOUT_SECONDS = 10


class SignupKind(StrEnum):
    """How the address is about to join

    PASSWORD is the sign-up form, PROVIDER a first sign-in through a sign-in provider, and EMAIL_CHANGE an
    existing account asking to move to the address
    """

    PASSWORD = "password"  # noqa: S105 - an enum value, not a secret
    PROVIDER = "provider"
    EMAIL_CHANGE = "email_change"


@dataclass(frozen=True)
class SignupAttempt:
    """What a check is told about an attempt

    The check is never told whether the address already has an account, so its answer cannot reveal it

    Attributes:
        email: Address spelled as a typed address is stored, with the capitals of the part before the @
            kept, so a check comparing addresses must do so without regard to case
        kind: How the address is about to join. A check written before the kind existed answers every
            kind alike, an email change included
        provider: The sign-in provider's slug for the provider kind, and None for the others. Kept apart
            from the kind because a slug can be any word, "password" included
    """

    email: str
    kind: SignupKind = SignupKind.PASSWORD
    provider: str | None = None


SignupCheck = Callable[[SignupAttempt], Awaitable[bool]]

_check: SignupCheck | None = None


def set_signup_check(check: SignupCheck) -> None:
    """Install the check every sign-up and email change must pass, replacing any installed before

    Args:
        check: Async function taking the attempt and returning True to allow it. Any other answer, an
            error it raises or an answer taking longer than SIGNUP_CHECK_TIMEOUT_SECONDS refuses the
            attempt. A refused attempt answers as an allowed one does and sends no email
    """
    global _check
    _check = check


async def is_signup_allowed(email: str, kind: SignupKind, provider: str | None = None) -> bool:
    """Return whether the installed check allows the attempt, or True when none is installed

    Args:
        email: Address the attempt is for
        kind: How the address is about to join
        provider: The sign-in provider's slug, for the provider kind only
    """
    check = _check
    if check is None:
        return True
    try:
        async with asyncio.timeout(SIGNUP_CHECK_TIMEOUT_SECONDS):
            answer = await check(SignupAttempt(email=email, kind=kind, provider=provider))
    except Exception as error:
        # Best-effort boundary: a check that fails must refuse rather than let everyone in. Only the
        # class is logged, since the error text may quote the address
        logger.warning("The sign-up check failed, so the attempt was refused (kind=%s): %s", kind.value, type(error).__name__)
        return False
    if not isinstance(answer, bool):
        # A check answering something other than True or False is a mistake in it, so it refuses as an
        # error does, and is logged the same way so its owner can find why every attempt is refused
        logger.warning(
            "The sign-up check answered with a value of type %s, not True or False, so the attempt was refused (kind=%s)",
            type(answer).__name__,
            kind.value,
        )
    return answer is True
