"""When an account at its email change caps can ask again, and the day its refusal names"""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from app.models.auth import EmailChangeRequestRecord
from app.models.user import User
from app.services.auth import email_change
from app.services.auth.email_change import find_email_change_pause
from tests.conftest import TestSession
from tests.routes.support.identity_helpers import _seed_users

# Every user here is in Toronto, where November 2030 has no clock change after the 3rd
_TORONTO = ZoneInfo("America/Toronto")


def _toronto(day: int, hour: int, minute: int = 0, *, month: int = 11) -> datetime:
    """Return a moment of 2030 on Toronto's clock, as UTC"""
    return datetime(2030, month, day, hour, minute, tzinfo=_TORONTO).astimezone(UTC)


async def _seeded_user(*made_at: datetime) -> User:
    """Save a user whose email change requests were made at these moments"""
    (user,) = await _seed_users("pause@example.com")
    async with TestSession() as session:
        session.add_all(EmailChangeRequestRecord(user_id=user.id, created_at=moment) for moment in made_at)
        await session.commit()
    return user


async def _pause_at(freeze_now, user: User, now: datetime) -> email_change.EmailChangePause | None:
    """Return the account's pause as it stands at the given moment"""
    freeze_now(email_change, now)
    async with TestSession() as session:
        return await find_email_change_pause(session, user)


async def test_daily_cap_reopens_once_the_oldest_request_is_a_day_old(freeze_now):
    """Three requests in a morning pause the account until the first is exactly a day old, and not a moment longer"""
    user = await _seeded_user(_toronto(28, 9), _toronto(28, 9, 30), _toronto(28, 10))

    afternoon = await _pause_at(freeze_now, user, _toronto(28, 15))
    just_before = await _pause_at(freeze_now, user, _toronto(29, 9) - timedelta(seconds=1))
    reopened = await _pause_at(freeze_now, user, _toronto(29, 9))

    assert afternoon == email_change.EmailChangePause("You can change your email address again on Nov 29, 2030", _toronto(29, 9))
    assert just_before is not None
    assert reopened is None


async def test_late_evening_requests_name_the_accounts_own_day(freeze_now):
    """The oldest request at 23:30 in Toronto reopens on Toronto's Nov 29, though it is already Nov 30 in UTC"""
    user = await _seeded_user(_toronto(28, 23, 30), _toronto(28, 23, 50), _toronto(29, 0, 10))

    pause = await _pause_at(freeze_now, user, _toronto(29, 8))

    assert pause is not None
    assert pause.reopens_at == _toronto(29, 23, 30)
    assert pause.reopens_at.date().day == 30, "the reopening is on the next day in UTC"
    assert pause.reason == "You can change your email address again on Nov 29, 2030"


async def test_cap_lowered_below_the_requests_made_waits_for_the_one_that_frees_a_place(freeze_now, monkeypatch):
    """With the daily setting lowered to 2 after three requests, the account waits for the second oldest, not the oldest"""
    monkeypatch.setattr(email_change, "EMAIL_CHANGE_DAILY_LIMIT", 2)
    user = await _seeded_user(_toronto(27, 22), _toronto(28, 1), _toronto(28, 8))

    pause = await _pause_at(freeze_now, user, _toronto(28, 12))

    assert pause is not None
    assert pause.reopens_at == _toronto(29, 1)
    assert pause.reason == "You can change your email address again on Nov 29, 2030"


async def test_30_day_cap_reopens_once_the_oldest_request_is_30_days_old(freeze_now):
    """Ten requests on ten days pause the account on a quiet day until the first is exactly 30 days old"""
    user = await _seeded_user(*(_toronto(day, 9) for day in range(5, 15)))

    quiet_day = await _pause_at(freeze_now, user, _toronto(20, 12))
    just_before = await _pause_at(freeze_now, user, _toronto(5, 9, month=12) - timedelta(seconds=1))
    reopened = await _pause_at(freeze_now, user, _toronto(5, 9, month=12))

    assert quiet_day == email_change.EmailChangePause("You can change your email address again on Dec 5, 2030", _toronto(5, 9, month=12))
    assert just_before is not None
    assert reopened is None


async def test_both_caps_full_wait_for_the_later_window(freeze_now):
    """An account at both caps is told the day the 30-day window frees a place, since the daily one frees first"""
    monthly = [_toronto(day, 9) for day in range(5, 12)]
    today = [_toronto(28, 9), _toronto(28, 9, 30), _toronto(28, 10)]
    user = await _seeded_user(*monthly, *today)

    pause = await _pause_at(freeze_now, user, _toronto(28, 15))

    assert pause == email_change.EmailChangePause("You can change your email address again on Dec 5, 2030", _toronto(5, 9, month=12))
