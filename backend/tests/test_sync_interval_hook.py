"""Sync interval check tests calling the hook directly, for what a job or route test cannot set up"""

import uuid
from datetime import timedelta

import pytest

from app.sync_interval_hook import (
    MAX_SYNC_GAP,
    SyncIntervalRequest,
    SyncPause,
    find_sync_interval,
    find_sync_interval_or_daily,
    set_sync_interval_check,
)

_USER_ID = uuid.uuid4()


async def test_find_sync_interval_with_no_check_installed_answers_none():
    """A server nobody installed a check on leaves every user on the daily schedule"""
    assert await find_sync_interval(_USER_ID) is None


@pytest.mark.parametrize("answer", [None, timedelta(days=3), SyncPause()], ids=["daily", "a_gap", "a_pause"])
async def test_find_sync_interval_returns_the_answer_the_check_gave_and_tells_it_the_user(answer):
    """The check is told whose connections the answer is for, and its answer reaches the caller whole"""
    seen: list[SyncIntervalRequest] = []

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        seen.append(request)
        return answer

    set_sync_interval_check(check)

    assert await find_sync_interval(_USER_ID) == answer
    assert seen == [SyncIntervalRequest(user_id=_USER_ID)]


async def test_find_sync_interval_lets_an_error_the_check_raises_reach_the_caller():
    """A check that fails never leaves a user on a schedule it didn't choose, so its error is the caller's to fail with"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        raise ConnectionError("The check failed")

    set_sync_interval_check(check)

    with pytest.raises(ConnectionError):
        await find_sync_interval(_USER_ID)


@pytest.mark.parametrize(
    "answer",
    [ConnectionError("The check failed"), TypeError("Nope")],
    ids=["an_error_it_raises", "a_wrong_type"],
)
async def test_find_sync_interval_or_daily_logs_a_failure_and_answers_the_daily_schedule(answer, caplog):
    """What must carry on while the check is down reads its failure as no answer, and the error is logged"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        raise answer

    set_sync_interval_check(check)

    assert await find_sync_interval_or_daily(_USER_ID) is None
    assert f"The sync interval check failed for user {_USER_ID}" in caplog.text


async def test_find_sync_interval_or_daily_returns_a_working_checks_answer_unchanged():
    """Only a failure falls back, so a pause the check gives still reaches the caller"""

    async def check(request: SyncIntervalRequest) -> SyncPause:
        return SyncPause()

    set_sync_interval_check(check)

    assert await find_sync_interval_or_daily(_USER_ID) == SyncPause()


@pytest.mark.parametrize("answer", [True, 86_400, "daily"], ids=["true", "seconds", "text"])
async def test_find_sync_interval_with_an_answer_of_another_type_raises(answer):
    """A number of seconds or a flag would be read as a gap or a pause by guesswork, so only the three answers count"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        return answer

    set_sync_interval_check(check)

    with pytest.raises(TypeError, match=type(answer).__name__):
        await find_sync_interval(_USER_ID)


@pytest.mark.parametrize("answer", [timedelta(0), timedelta(hours=-1)], ids=["zero", "negative"])
async def test_find_sync_interval_with_a_gap_of_zero_or_less_raises(answer):
    """A gap that isn't longer than zero would queue a sync at every scan"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        return answer

    set_sync_interval_check(check)

    with pytest.raises(ValueError, match="longer than zero"):
        await find_sync_interval(_USER_ID)


@pytest.mark.parametrize("answer", [MAX_SYNC_GAP + timedelta(seconds=1), timedelta.max], ids=["just-over", "largest"])
async def test_find_sync_interval_with_a_gap_longer_than_the_most_allowed_raises(answer):
    """A gap far enough out would overflow the date the next sync is set to, so it is refused where it is read"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        return answer

    set_sync_interval_check(check)

    with pytest.raises(ValueError, match="longer than 3650 days"):
        await find_sync_interval(_USER_ID)


async def test_find_sync_interval_accepts_the_longest_gap_allowed():
    """The limit itself is a gap the app can set"""

    async def check(request: SyncIntervalRequest) -> timedelta:
        return MAX_SYNC_GAP

    set_sync_interval_check(check)

    assert await find_sync_interval(_USER_ID) == MAX_SYNC_GAP
