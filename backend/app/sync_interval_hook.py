"""A supported point to set how often one user's bank connections sync, or to pause them

Code built on the app installs one check with set_sync_interval_check. Each time the app sets the next
sync of a user's bank connections, it asks the check how long the gap should be, and a scheduled sync is
asked the same before it runs. With no check installed, every user's connections sync on the daily
schedule, at the daily sync time each user chose
"""

import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta

logger = logging.getLogger(__name__)

# The longest gap a check may ask for. A longer one is a pause by another name, and one far enough out
# overflows the date the next sync is set to
MAX_SYNC_GAP = timedelta(days=3650)


@dataclass(frozen=True)
class SyncIntervalRequest:
    """What a check is told when the app needs how often a user's connections sync

    Attributes:
        user_id: The user whose bank connections the answer is for
    """

    user_id: uuid.UUID


@dataclass(frozen=True)
class SyncPause:
    """A check's answer that the user's connections sync nothing on their own until the check says otherwise"""


SyncIntervalCheck = Callable[[SyncIntervalRequest], Awaitable[timedelta | SyncPause | None]]

_check: SyncIntervalCheck | None = None


def set_sync_interval_check(check: SyncIntervalCheck) -> None:
    """Install the check asked how often a user's bank connections sync, replacing any installed before

    Args:
        check: Async function taking the request and returning None for the daily schedule, a timedelta
            for the gap between one sync and the next, or a SyncPause for no scheduled sync until it
            answers otherwise. A gap replaces the user's daily sync time. The gap is longer than zero and at
            most 3,650 days, and the app adds its usual random wait of
            up to 30 minutes to it. A paused user's connections still sync when the user presses Sync
            now. The answer takes effect the next time the app sets that user's next sync, and a
            pause ends with the first scheduled scan after the check stops answering with one. An
            error it raises stops a scan queueing that connection and fails a job before it starts.
            Where the app must carry on, as when it ends a job, reads a link's status or saves a new
            daily sync time, it logs the
            error and treats the answer as the daily schedule. It runs inside the bank sync worker
            and the requests that read a link's status, so it must return quickly and put its own
            time limit on anything it waits for
    """
    global _check
    _check = check


async def find_sync_interval(user_id: uuid.UUID) -> timedelta | SyncPause | None:
    """Ask the installed check, and return its answer, or None when none is installed

    Args:
        user_id: The user whose bank connections the answer is for

    Raises:
        TypeError: The check answered with something other than None, a timedelta or a SyncPause
        ValueError: The check answered with a gap of zero or less, or one longer than MAX_SYNC_GAP
    """
    check = _check
    if check is None:
        return None

    # An error the check raises is left to propagate, so a check that fails never leaves a user on a
    # schedule it didn't choose
    answer = await check(SyncIntervalRequest(user_id=user_id))
    if answer is not None and not isinstance(answer, timedelta | SyncPause):
        raise TypeError(f"The sync interval check answered with a value of type {type(answer).__name__}, not None, a timedelta or a SyncPause")
    if isinstance(answer, timedelta) and answer <= timedelta(0):
        raise ValueError("The sync interval check answered with a gap that is not longer than zero")
    if isinstance(answer, timedelta) and answer > MAX_SYNC_GAP:
        raise ValueError(
            f"The sync interval check answered with a gap longer than {MAX_SYNC_GAP.days} days, so it should answer SyncPause instead"
        )
    return answer


async def find_sync_interval_or_daily(user_id: uuid.UUID) -> timedelta | SyncPause | None:
    """Ask the installed check as find_sync_interval does, and answer None for the daily schedule when it fails

    For what must carry on while the check is down: ending a job, which has to record its outcome,
    reading a link's status, which a user's own Sync now reads first, and saving a new daily sync time
    or timezone, which moves the links' next syncs. The error is logged

    Args:
        user_id: The user whose bank connections the answer is for
    """
    try:
        return await find_sync_interval(user_id)
    except Exception:
        logger.exception("The sync interval check failed for user %s, so the daily schedule applies", user_id)
        return None
