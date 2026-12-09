"""Changing the daily bank sync time, or the timezone it is read in, moves each link's next daily sync

Guards against a new time taking effect only after one more sync at the old time, against a time
already past today syncing at once, against a retry losing its time, and against a save that changes
nothing re-drawing every link's random wait
"""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select

from app.models.bank_connection import BankAccountLink, BankConnection, BankLinkState
from app.services.bank_sync import schedule
from app.services.users import profile_update
from app.sync_interval_hook import set_sync_interval_check
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _commit_link, _commit_listed_connection, _new_account, _sign_up

_TORONTO = ZoneInfo("America/Toronto")
_VANCOUVER = ZoneInfo("America/Vancouver")

# A sync at 6:12 pm on Tuesday 6 October in Toronto, the zone _sign_up stores, left its link due at
# 6:12 pm the next day
_LAST_SYNC = datetime(2026, 10, 6, 18, 12, tzinfo=_TORONTO)
_SYNCED = {"importing": False, "last_success_at": _LAST_SYNC, "last_attempt_at": _LAST_SYNC, "next_attempt_at": _LAST_SYNC + timedelta(days=1)}


@pytest.fixture(autouse=True)
def _no_random_wait(monkeypatch):
    """Draw every random wait as none, so each next sync falls exactly on the chosen time"""
    monkeypatch.setattr(schedule, "randbelow", lambda limit: 0)


async def _next_attempts(*links: BankAccountLink) -> list[datetime | None]:
    """Return each link's stored next attempt"""
    async with TestSession() as session:
        return [await session.scalar(select(BankAccountLink.next_attempt_at).where(BankAccountLink.id == link.id)) for link in links]


async def _next_sync(connection: BankConnection) -> datetime | None:
    """Return the connection's stored next scheduled sync"""
    async with TestSession() as session:
        return await session.scalar(select(BankConnection.next_sync_at).where(BankConnection.id == connection.id))


async def _two_links(client, headers, owner_id) -> tuple[BankConnection, BankAccountLink, BankAccountLink]:
    """Commit a connection with Everyday waiting for its daily sync and Savings waiting to retry at 10:12 pm Tuesday"""
    connection = await _commit_listed_connection(owner_id, "ACT-everyday", "ACT-savings", discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, "ACT-everyday", **_SYNCED)
    retry_at = _LAST_SYNC + timedelta(hours=4)
    savings = await _commit_link(
        await _new_account(client, headers, "Savings"),
        connection,
        "ACT-savings",
        **_SYNCED | {"retry_count": 1, "last_failure_reason": "Fake Bank Online couldn't be reached", "next_attempt_at": retry_at},
    )
    return connection, everyday, savings


async def test_daily_sync_time_change_moves_each_daily_sync_and_leaves_a_retry(client, pin_clock):
    """At 10 pm Tuesday, choosing 7:30 am moves Everyday to 7:30 am Wednesday, and Savings keeps its retry, which the connection syncs first"""
    pin_clock(datetime(2026, 10, 6, 22, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection, everyday, savings = await _two_links(client, headers, owner_id)

    response = await client.patch("/me", json={"bank_sync_time": "07:30"}, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["bank_sync_time"] == "07:30:00"
    assert await _next_attempts(everyday, savings) == [datetime(2026, 10, 7, 7, 30, tzinfo=_TORONTO), _LAST_SYNC + timedelta(hours=4)]
    assert await _next_sync(connection) == _LAST_SYNC + timedelta(hours=4), "the connection's next sync is its earliest link's"


async def test_daily_sync_time_already_past_today_waits_for_tomorrow(client, pin_clock, monkeypatch):
    """At 11 am Wednesday, choosing 7:30 am moves Everyday to 7:30 am Thursday rather than syncing it at once, plus the random wait"""
    pin_clock(datetime(2026, 10, 7, 11, 0, tzinfo=_TORONTO), profile_update)
    monkeypatch.setattr(schedule, "randbelow", lambda limit: limit - 1)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, **_SYNCED)

    response = await client.patch("/me", json={"bank_sync_time": "07:30"}, headers=headers)

    assert response.status_code == 200, response.text
    assert await _next_attempts(everyday) == [datetime(2026, 10, 8, 8, 0, tzinfo=_TORONTO)]


async def test_daily_sync_time_less_than_12_hours_after_the_last_sync_waits_for_tomorrow(client, pin_clock):
    """At 7 pm Tuesday, 48 minutes after the last sync, choosing 7:30 pm moves Everyday to 7:30 pm Wednesday, not tonight"""
    pin_clock(datetime(2026, 10, 6, 19, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, **_SYNCED)

    response = await client.patch("/me", json={"bank_sync_time": "19:30"}, headers=headers)

    assert response.status_code == 200, response.text
    assert await _next_attempts(everyday) == [datetime(2026, 10, 7, 19, 30, tzinfo=_TORONTO)]


async def test_daily_sync_time_change_leaves_links_not_waiting_for_a_daily_sync(client, pin_clock):
    """A link never synced, one still importing with no next sync and one unlinked all keep what they had"""
    pin_clock(datetime(2026, 10, 6, 22, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, "ACT-new", "ACT-importing", "ACT-gone", discovered_at=_LAST_SYNC)
    never = await _commit_link(
        await _new_account(client, headers, "New"),
        connection,
        "ACT-new",
        **_SYNCED | {"last_success_at": None, "last_attempt_at": None, "next_attempt_at": _LAST_SYNC},
    )
    importing = await _commit_link(
        await _new_account(client, headers, "Importing"), connection, "ACT-importing", **_SYNCED | {"importing": True, "next_attempt_at": None}
    )
    gone = await _commit_link(
        await _new_account(client, headers, "Gone"),
        connection,
        "ACT-gone",
        **_SYNCED | {"state": BankLinkState.UNLINKED, "unlinked_at": _LAST_SYNC},
    )

    response = await client.patch("/me", json={"bank_sync_time": "07:30"}, headers=headers)

    assert response.status_code == 200, response.text
    assert await _next_attempts(never, importing, gone) == [_LAST_SYNC, None, _SYNCED["next_attempt_at"]]


async def test_timezone_change_moves_the_daily_sync_to_the_chosen_time_in_the_new_timezone(client, pin_clock):
    """With 6 pm chosen, moving to Vancouver moves Everyday's next sync to 6 pm Wednesday there"""
    pin_clock(datetime(2026, 10, 6, 22, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, **_SYNCED)

    response = await client.patch("/me", json={"tz": "America/Vancouver"}, headers=headers)

    assert response.status_code == 200, response.text
    assert await _next_attempts(everyday) == [datetime(2026, 10, 7, 18, 0, tzinfo=_VANCOUVER)]


async def test_profile_save_resending_the_same_time_and_timezone_moves_nothing(client, pin_clock):
    """A save that sends the time and timezone the user already has leaves Everyday's next sync where it was"""
    pin_clock(datetime(2026, 10, 6, 22, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, **_SYNCED)

    response = await client.patch("/me", json={"bank_sync_time": "18:00:00", "tz": "America/Toronto"}, headers=headers)

    assert response.status_code == 200, response.text
    assert await _next_attempts(everyday) == [_SYNCED["next_attempt_at"]]


async def test_daily_sync_time_change_moves_nothing_under_a_gap_from_the_sync_interval_check(client, pin_clock):
    """While code built on the app sets a 7-day gap, choosing 7:30 am saves but leaves Everyday's next sync to the gap"""
    pin_clock(datetime(2026, 10, 6, 22, 0, tzinfo=_TORONTO), profile_update)
    headers, owner_id = await _sign_up(client)
    connection = await _commit_listed_connection(owner_id, discovered_at=_LAST_SYNC)
    everyday = await _commit_link(await _new_account(client, headers, "Everyday"), connection, **_SYNCED)

    async def weekly(_request):
        return timedelta(days=7)

    set_sync_interval_check(weekly)

    response = await client.patch("/me", json={"bank_sync_time": "07:30"}, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["bank_sync_time"] == "07:30:00"
    assert await _next_attempts(everyday) == [_SYNCED["next_attempt_at"]]


async def test_daily_sync_time_refused_when_empty(client):
    """An empty time is refused by name and saves nothing"""
    headers, _ = await _sign_up(client)

    empty = await client.patch("/me", json={"bank_sync_time": None}, headers=headers)

    assert (empty.status_code, empty.json()["detail"]) == (422, "Cannot set to null: bank_sync_time")
    assert (await client.get("/me", headers=headers)).json()["bank_sync_time"] == "18:00:00"
