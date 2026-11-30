"""A supported point to decide whether an account may unlink a sign-in provider

Code built on the app installs one check with set_unlink_check. Before an account unlinks a provider,
the app asks the check. With no check installed, every account may unlink any provider, within the app's own rule that an account
keeps a way to sign in
"""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from app.allowance_hook import Refusal

logger = logging.getLogger(__name__)

# How long the check may take before an unlink fails. A check may ask an outside service, and a
# request waiting on one that stalled would hold its place in the server for as long
UNLINK_CHECK_TIMEOUT_SECONDS = 10


@dataclass(frozen=True)
class ProviderUnlink:
    """What a check is told about an unlink

    Attributes:
        user_id: Account the provider would be unlinked from
        provider: The sign-in provider's slug
    """

    user_id: uuid.UUID
    provider: str


UnlinkCheck = Callable[[ProviderUnlink], Awaitable[Refusal | None]]

_check: UnlinkCheck | None = None


class UnlinkCheckFailedError(Exception):
    """The installed check raised, timed out or answered with something other than None or a Refusal"""


def set_unlink_check(check: UnlinkCheck) -> None:
    """Install the check asked before an account unlinks a provider, replacing any installed before

    Args:
        check: Async function taking the unlink and returning None to allow it or a Refusal to
            refuse it. A refusal answers the unlink with 403 and the reason, and nothing is removed.
            An error it raises, an answer taking longer than UNLINK_CHECK_TIMEOUT_SECONDS or any other
            answer fails the unlink as a server fault does, so nothing is removed. The app's own rule
            that an account keeps a way to sign in is applied first
    """
    global _check
    _check = check


async def find_unlink_refusal(unlink: ProviderUnlink) -> Refusal | None:
    """Ask the installed check, and return its refusal, or None when it allows or none is installed

    Args:
        unlink: The account and provider about to be unlinked

    Raises:
        UnlinkCheckFailedError: The check raised, timed out or answered wrongly. Only the class of what
            went wrong is logged, and the error carries no cause, since the check's error text may
            quote the account's address
    """
    check = _check
    if check is None:
        return None
    try:
        async with asyncio.timeout(UNLINK_CHECK_TIMEOUT_SECONDS):
            answer = await check(unlink)
    except Exception as error:
        # Best-effort boundary: a check that fails must refuse rather than let the unlink through. Only
        # the class is logged, since the error text may quote the account's address
        logger.warning("The unlink check failed and counts as a refusal: %s", type(error).__name__)
        raise UnlinkCheckFailedError from None
    if answer is not None and not isinstance(answer, Refusal):
        logger.warning("The unlink check answered with a value of type %s, not None or a Refusal", type(answer).__name__)
        raise UnlinkCheckFailedError
    return answer
