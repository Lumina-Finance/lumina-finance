"""The daily schedule of a connection's syncs, and how the due scan queues them

A linked account syncs once a day, at the daily sync time its owner chose, read in their profile
timezone. A sync that brings it up to date through today sets its next attempt to the first chosen
time at least 12 hours after the sync started, plus a random 0 to 30 minutes, so syncs don't land on
the hour, as providers ask of their clients. A sync takes in every link due within the next 12 hours, so the links
of one connection converge on one daily request. A link whose bank needs a sign-in keeps the daily
schedule, since retrying can't fix it but the user may fix it at the provider at any time. Changing
the daily sync time or the timezone moves each link's next daily sync at once

Code built on the app may set another gap for one owner's connections, or pause them, through the
sync interval check (app.sync_interval_hook). The gap replaces the daily sync time, with the same random
wait, from the next time a sync ends and sets the owner's next one. A pause leaves the owner's links
due at once. The scan queues nothing for them, and a scheduled or retry job that comes up ends without
syncing, so lifting the pause brings them due at the next scan. A sync the user asked for still runs

A connection's next scheduled sync is the earliest time any of its links is due, among those active
and not held back by the review pause. Each is due when the window planner would take it in: at its
next attempt, or at once when none is set, such as while it imports, but not before the first day it
needs has started in the owner's timezone, so no sync is queued that would find no day to fetch for
it. A link waiting to retry is due at its retry, so the scan merges into the retry queued for it, or
queues one when the job that should have queued it stopped first.
A link waiting for its bank account to be chosen again syncs nothing, but keeps the connection's
bank accounts listed at the daily sync time after the last listing was sent, so the link resumes by itself once the
provider lists its bank account as before. Every job works it out again as it ends, so a link that
changed outside a job, such as one unlinked, at worst brings forward a sync that then finds nothing
due and sends nothing

The due scan queues a scheduled sync for each connection due one, as its owner, to run once the
connection's request budget has a request free, merging into any sync already queued for it. A
connection whose bank accounts were never listed has no link to come due. It is due a sync that
lists them once nothing is under way for it, so a claim stopped mid-listing isn't left empty. A
connection whose provider this server has turned off gets no scheduled sync, since one could only
fail, and stays due, so the first scan after the provider is allowed again queues one. Nothing here
fetches or stores, so another policy, such as syncing inactive users less often, can change who is
due without touching ingestion
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from secrets import randbelow
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_connection import BankAccountLink, BankConnection, BankLinkState
from app.models.bank_sync_job import BankSyncJobKind
from app.models.user import User
from app.services.bank_sync.availability import LIVE_LINK, adapter_for, enabled_adapters
from app.services.bank_sync.jobs import enqueue_bank_sync_job
from app.services.bank_sync.provider_requests import read_request_budget
from app.services.bank_sync.retries import is_waiting_to_retry
from app.services.bank_sync.windows import next_due_at
from app.services.cache_state.updates import mark_user_status_changed
from app.sync_interval_hook import SyncPause
from app.utils.dates import resolve_timezone

# A sync this soon before the chosen time already brought in that day, so the next daily sync waits
# for the chosen time after it rather than spending a request minutes later. It matches the window a
# sync takes links in from, so a link never syncs twice inside it
MIN_DAILY_SYNC_GAP = timedelta(hours=12)

# Plus a random wait of up to this long, so syncs spread out rather than land on the hour, as
# providers ask of their clients
DAILY_SYNC_SPREAD = timedelta(minutes=30)


@dataclass(frozen=True)
class DailySyncTime:
    """When in the day an owner's connections sync: the chosen time in the owner's profile timezone"""

    at: time
    timezone: ZoneInfo

    def first_after(self, earliest: datetime) -> datetime:
        """Return the first moment at or after earliest that the clock in the timezone shows the chosen time

        A chosen time a clock change skips that day falls when the clocks have moved on, an hour later
        """
        day = earliest.astimezone(self.timezone).date()
        moment = datetime.combine(day, self.at, tzinfo=self.timezone)
        if moment < earliest:
            moment = datetime.combine(day + timedelta(days=1), self.at, tzinfo=self.timezone)
        return moment.astimezone(UTC)


async def read_daily_sync_time(db: AsyncSession, owner_id: uuid.UUID) -> DailySyncTime:
    """Return the daily sync time an owner chose, with their profile timezone

    Args:
        db: A session that reaches the owner's profile
        owner_id: The owner of the connections
    """
    at, tz = (await db.execute(select(User.bank_sync_time, User.tz).where(User.id == owner_id))).one()
    return DailySyncTime(at=at, timezone=resolve_timezone(tz))


def next_scheduled_sync(started_at: datetime, interval: timedelta | SyncPause | None, daily: DailySyncTime) -> datetime:
    """Return when the links a sync started at this moment next sync, plus a random 0 to 30 minutes

    On the daily schedule that is the owner's chosen time, the first one at least 12 hours after the
    sync started, so it keeps its local time across a clock change. A gap the sync interval check
    sets is counted in elapsed time instead. An owner whose syncing is paused has no next sync to wait
    for, so the links are due at once, which no scan queues while the pause lasts and the first scan
    after it queues

    Args:
        started_at: When the sync started, as an aware time
        interval: The owner's sync interval answer: None for the daily schedule, a gap, or a pause
        daily: The owner's daily sync time
    """
    if isinstance(interval, SyncPause):
        return started_at
    if interval is None:
        return daily.first_after(started_at + MIN_DAILY_SYNC_GAP) + _draw_spread()
    return started_at + interval + _draw_spread()


def _draw_spread() -> timedelta:
    """Draw the random wait of 0 to 30 minutes added to each next sync"""
    return timedelta(seconds=randbelow(int(DAILY_SYNC_SPREAD.total_seconds()) + 1))


async def move_daily_syncs(db: AsyncSession, owner_id: uuid.UUID, *, now: datetime, interval: timedelta | SyncPause | None) -> None:
    """Move the next daily sync of each of an owner's links to their daily sync time, as it now stands

    For when the owner changes the daily sync time or the profile timezone. Each link waiting for its
    next daily sync takes the first chosen time still to come that is at least 12 hours after its last
    attempt, plus the random wait, so a time already past today waits for tomorrow rather than
    syncing at once. A link waiting to retry keeps its retry, and one that never attempted a sync is
    due already. A gap set by the sync interval check ignores the daily sync time, so nothing moves
    under one

    Args:
        db: The owner's session, committed by the caller after the profile change is flushed
        owner_id: The owner whose links move
        now: The current time
        interval: The owner's sync interval answer, asked by the caller before it locked anything
    """
    if interval is not None:
        return
    daily = await read_daily_sync_time(db, owner_id)
    connections = (
        await db.scalars(
            select(BankConnection)
            .where(BankConnection.owner_id == owner_id)
            .order_by(BankConnection.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    for connection in connections:
        links = (
            await db.scalars(
                select(BankAccountLink)
                .where(BankAccountLink.connection_id == connection.id, LIVE_LINK)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
        for link in links:
            if link.next_attempt_at is not None and link.last_attempt_at is not None and not is_waiting_to_retry(link):
                earliest = max(link.last_attempt_at + MIN_DAILY_SYNC_GAP, now)
                link.next_attempt_at = daily.first_after(earliest) + _draw_spread()
        await schedule_next_sync(db, connection, now=now, interval=None)
    if connections:
        await mark_user_status_changed(db, owner_id)


async def schedule_next_sync(
    db: AsyncSession,
    connection: BankConnection,
    *,
    now: datetime,
    interval: timedelta | SyncPause | None,
    skipped: Collection[uuid.UUID] = (),
) -> None:
    """Set the connection's next scheduled sync to the earliest time any of its links is due

    A link waiting for its bank account to be chosen again is due the connection's next daily
    listing, at the daily sync time after the last one was sent, whether it worked or failed. A link a sync just left
    out, as its account is read-only, records no attempt and so stays due, and is looked at again no
    sooner than the next scheduled sync, so it resumes within a day once its account can change again
    without a sync queued every scan meanwhile. A connection with no link due has no next scheduled
    sync, so the due scan passes it by until a link is due again through a sync of its own, such as
    the one a lifted review pause queues

    Args:
        db: The connection owner's session, committed by the caller
        connection: The connection, locked by the caller
        now: The current time, when a link with no next attempt set is due
        interval: The owner's sync interval answer, read once by the caller
        skipped: The links the ending sync left out as read-only
    """
    # A provider no longer installed is sent nothing, so nothing is scheduled for it
    adapter = adapter_for(connection.provider)
    if adapter is None:
        connection.next_sync_at = None
        return
    links = (await db.scalars(select(BankAccountLink).where(BankAccountLink.connection_id == connection.id, LIVE_LINK))).all()
    daily = await read_daily_sync_time(db, connection.owner_id)
    overlap_days = adapter.revisit_overlap_days
    looked_at_again = next_scheduled_sync(now, interval, daily)
    due = [
        max(due_at, looked_at_again) if link.id in skipped else due_at
        for link in links
        if (due_at := next_due_at(link, now=now, timezone=daily.timezone, overlap_days=overlap_days)) is not None
    ]
    if any(link.state == BankLinkState.CHOOSE_ACCOUNT for link in links):
        listed = [at for at in (connection.discovered_at, connection.discovery_failed_at) if at is not None]
        due.append(next_scheduled_sync(max(listed, default=now), interval, daily))
    connection.next_sync_at = min(due, default=None)


async def queue_scheduled_sync(db: AsyncSession, connection_id: uuid.UUID, *, now: datetime) -> None:
    """Queue a scheduled sync of a connection the due scan found due, for once a request is free

    A sync run while the budget is spent would only find no request and queue itself again, so it
    waits for the oldest request to leave the rolling day, or for the provider's word that its quota
    is spent to run out. A connection whose bank accounts were never listed has them listed first

    Args:
        db: The connection owner's session, committed by the caller
        connection_id: The connection the scan found due
        now: When the scan started
    """
    connection = await db.get(BankConnection, connection_id)

    # Disconnected since the scan listed it, or its provider is turned off or no longer installed on
    # this server, since every sync would fail on until it is back
    if connection is None or connection.provider not in enabled_adapters():
        return
    budget = await read_request_budget(db, connection, now=now)
    discover = connection.discovered_at is None
    await enqueue_bank_sync_job(
        db,
        owner_id=connection.owner_id,
        connection_id=connection.id,
        kind=BankSyncJobKind.SCHEDULED,
        discover=discover,
        run_after=budget.available_again_at,
    )

    # The connection now shows a listing pending, so the owner's open pages are told of it
    if discover:
        await mark_user_status_changed(db, connection.owner_id)
