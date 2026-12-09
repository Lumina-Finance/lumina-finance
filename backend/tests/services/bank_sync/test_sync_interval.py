"""How the installed sync interval check changes when one owner's bank connections sync

With no check every connection syncs on the daily schedule. A check may give one owner a longer gap,
which sets that owner's next sync that far ahead plus the usual random wait, or pause the owner's
syncing, which leaves their links due at once and queues nothing until the pause lifts. A sync the
user asked for is never held back
"""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, update

from app.allowance_hook import AllowanceKind
from app.encryption import encrypt
from app.models.bank_connection import BankAccountLink, BankConnection
from app.models.bank_sync_job import BankSyncJob, BankSyncJobKind
from app.models.user import User
from app.services.bank_sync.providers.contract import FetchResult, ProviderRecord
from app.services.bank_sync.worker import enqueue_due_work
from app.sync_interval_hook import SyncIntervalRequest, SyncPause, set_sync_interval_check
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.routes.support.bank_sync_helpers import (
    _attempts,
    _build_account,
    _build_bank_connection,
    _build_bank_link,
    _build_external_account,
    _seed_job,
)
from tests.services.bank_sync.fake_provider import FakeProviderAdapter, _bank_account
from tests.services.bank_sync.stand_ins import FROZEN_LOCAL_TIME, FROZEN_NOW
from tests.services.bank_sync.support import _CREDENTIAL, _KNOWN_BANK_IDS, _run_jobs_until_none_is_due, _set_owner_sync_time

pytestmark = pytest.mark.usefixtures("worker_sessions")

# Yesterday's daily sync in the owner's Brisbane left each link complete through 3 October
_YESTERDAYS_SYNC = datetime(2026, 10, 3, 9, 0, tzinfo=ZoneInfo("Australia/Brisbane"))

# The longest random wait a sync adds to its gap
_LONGEST_WAIT = timedelta(minutes=30)

_THREE_DAYS = timedelta(days=3)


def _answer_for(answers: dict) -> None:
    """Install a check answering each owner as the table says, and None, the daily schedule, for any other"""

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        return answers.get(request.user_id)

    set_sync_interval_check(check)


async def _link_on(connection: BankConnection, external_id: str) -> BankAccountLink:
    """Commit an account linked to the bank account, which yesterday's daily sync left complete

    The connection gets a credential the job can read, was listed an hour ago and has its owner in Brisbane
    """
    account = _build_account(connection.owner_id, name=external_id)
    listed = _build_external_account(connection, external_id)
    link = _build_bank_link(account, connection, external_id, last_success_at=_YESTERDAYS_SYNC, importing=False)
    link.import_start = date(2026, 1, 1)
    link.checkpoint = date(2026, 10, 3)
    async with TestSession() as session:
        stored = await session.get(BankConnection, connection.id)
        stored.credential_encrypted = encrypt(_CREDENTIAL)
        stored.discovered_at = FROZEN_NOW - timedelta(hours=1)
        (await session.get(User, stored.owner_id)).tz = "Australia/Brisbane"
        session.add_all([account, listed])
        await session.flush()
        session.add(link)
        await session.commit()
    return link


async def _next_sync_at(connection: BankConnection) -> datetime | None:
    """Return when the connection's next scheduled sync is due"""
    async with TestSession() as session:
        return await session.scalar(select(BankConnection.next_sync_at).where(BankConnection.id == connection.id))


async def _make_due(connection: BankConnection, now: datetime) -> None:
    """List the connection a day ago and make its scheduled sync due since five minutes ago"""
    async with TestSession() as session:
        await session.execute(
            update(BankConnection)
            .where(BankConnection.id == connection.id)
            .values(discovered_at=now - timedelta(days=1), next_sync_at=now - timedelta(minutes=5))
        )
        await session.commit()


async def _queued_kinds() -> list[BankSyncJobKind]:
    """Return the kind of every job, queued or run"""
    async with TestSession() as session:
        return list(await session.scalars(select(BankSyncJob.kind)))


@pytest.fixture
def returns_both(fake_provider: FakeProviderAdapter) -> None:
    """Make the provider answer every fetch with both bank accounts the tests link, with nothing new"""
    fake_provider.outcomes = [FetchResult(accounts=(_bank_account("ACT-one"), _bank_account("ACT-two")))] * 4


async def test_with_no_check_a_connection_next_syncs_on_the_daily_schedule(connections, frozen_now, day_later, returns_both):
    """A server nobody installed a check on schedules the next sync at the owner's daily sync time tomorrow plus the random wait"""
    await _set_owner_sync_time(connections[0], FROZEN_LOCAL_TIME)
    link = await _link_on(connections[0], "ACT-one")
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)

    await _run_jobs_until_none_is_due()

    assert (await _attempts(link))[0][4] == frozen_now + day_later
    assert await _next_sync_at(connections[0]) == frozen_now + day_later


async def test_a_longer_gap_sets_the_next_sync_that_far_ahead_for_that_owners_connections_only(
    connections, frozen_now, day_later, returns_both
):
    """The first owner's check answer is three days, the second owner's is none, so only the first syncs later

    The random wait is added to the three days as it is to the day, drawn at its longest here
    """
    await _set_owner_sync_time(connections[1], FROZEN_LOCAL_TIME)
    slow = await _link_on(connections[0], "ACT-one")
    daily = await _link_on(connections[1], "ACT-two")
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)
    await _seed_job(connections[1], BankSyncJobKind.SCHEDULED)
    _answer_for({connections[0].owner_id: _THREE_DAYS})

    await _run_jobs_until_none_is_due()

    assert (await _attempts(slow))[0][4] == frozen_now + _THREE_DAYS + _LONGEST_WAIT
    assert await _next_sync_at(connections[0]) == frozen_now + _THREE_DAYS + _LONGEST_WAIT
    assert (await _attempts(daily))[0][4] == frozen_now + day_later
    assert await _next_sync_at(connections[1]) == frozen_now + day_later


@pytest.mark.usefixtures("day_later")
async def test_a_shorter_gap_takes_effect_at_the_next_scheduling_without_a_restart(connections, frozen_now, returns_both):
    """The same owner is first given three days, then six hours, and the second sync schedules the shorter gap"""
    link = await _link_on(connections[0], "ACT-one")
    owner = connections[0].owner_id
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)
    _answer_for({owner: _THREE_DAYS})
    await _run_jobs_until_none_is_due()

    # A day later the link is behind again, so the next job fetches it and schedules it afresh
    async with TestSession() as session:
        stored = await session.get(BankAccountLink, link.id)
        stored.checkpoint = date(2026, 10, 3)
        stored.last_success_at = _YESTERDAYS_SYNC
        stored.next_attempt_at = None
        await session.commit()
    _answer_for({owner: timedelta(hours=6)})
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)
    await _run_jobs_until_none_is_due()

    assert (await _attempts(link))[0][4] == frozen_now + timedelta(hours=6) + _LONGEST_WAIT


async def test_a_pause_leaves_the_links_due_at_once_and_the_scan_queues_nothing_until_it_lifts(connections, frozen_now):
    """The owner is paused while their connection is due: a scan queues nothing, and the first scan after the pause lifts queues the sync"""
    await _link_on(connections[0], "ACT-one")
    await _make_due(connections[0], frozen_now)
    _answer_for({connections[0].owner_id: SyncPause()})

    await enqueue_due_work()
    await enqueue_due_work()
    queued_while_paused = await _queued_kinds()

    _answer_for({})
    await enqueue_due_work()

    assert queued_while_paused == []
    assert await _queued_kinds() == [BankSyncJobKind.SCHEDULED]


async def test_a_pause_stops_only_the_paused_owners_connections_and_asks_the_check_once_for_each_owner(connections, frozen_now):
    """Two owners are due a sync, the first is paused and the second isn't, and the first owner's two connections cost one question"""
    await _link_on(connections[0], "ACT-one")
    await _link_on(connections[1], "ACT-two")
    async with TestSession() as session:
        second = _build_bank_connection(connections[0].owner_id)
        session.add(second)
        await session.commit()
    await _make_due(connections[0], frozen_now)
    await _make_due(second, frozen_now)
    await _make_due(connections[1], frozen_now)
    asked: list[SyncIntervalRequest] = []

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        asked.append(request)
        return SyncPause() if request.user_id == connections[0].owner_id else None

    set_sync_interval_check(check)

    await enqueue_due_work()

    async with TestSession() as session:
        queued_for = set(await session.scalars(select(BankSyncJob.connection_id)))
    assert queued_for == {connections[1].id}
    assert sorted(request.user_id for request in asked) == sorted({connections[0].owner_id, connections[1].owner_id})


async def test_a_scheduled_job_queued_before_a_pause_ends_without_syncing_and_records_no_failure(
    connections, frozen_now, returns_both, fake_provider: FakeProviderAdapter, sent_action_emails
):
    """The job was queued before the pause began, so it finishes with nothing fetched, failed, emailed or queued after it"""
    link = await _link_on(connections[0], "ACT-one")
    await _make_due(connections[0], frozen_now)
    before = await _attempts(link)
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)
    _answer_for({connections[0].owner_id: SyncPause()})

    await _run_jobs_until_none_is_due()

    async with TestSession() as session:
        outcomes = list(await session.execute(select(BankSyncJob.kind, BankSyncJob.status)))
    assert outcomes == [(BankSyncJobKind.SCHEDULED, "succeeded")], "the job finished and queued no other"
    assert fake_provider.fetches == []
    assert await _attempts(link) == before
    assert sent_action_emails == []
    assert await _next_sync_at(connections[0]) <= frozen_now, "the connection stays due for when the pause lifts"


@pytest.mark.parametrize("kind", [BankSyncJobKind.SCHEDULED, BankSyncJobKind.RETRY])
async def test_a_pause_holds_the_retry_of_a_failed_attempt_the_app_queued_itself_and_leaves_no_job_behind(
    connections, frozen_now, returns_both, fake_provider: FakeProviderAdapter, kind
):
    """A link waiting on a retry after a failed scheduled sync is not fetched while the owner is paused

    The held scheduled job, and the retry it or the failure queued, both end quietly and queue no other
    """
    link = await _link_on(connections[0], "ACT-one")
    async with TestSession() as session:
        await session.execute(
            update(BankAccountLink)
            .where(BankAccountLink.id == link.id)
            .values(retry_count=1, next_attempt_at=frozen_now - timedelta(minutes=5))
        )
        await session.commit()
    before = await _attempts(link)
    await _seed_job(connections[0], kind)
    _answer_for({connections[0].owner_id: SyncPause()})

    await _run_jobs_until_none_is_due()

    async with TestSession() as session:
        outcomes = list(await session.execute(select(BankSyncJob.kind, BankSyncJob.status)))
    assert outcomes == [(kind, "succeeded")]
    assert fake_provider.fetches == []
    assert await _attempts(link) == before


async def test_a_scan_queues_the_other_owners_connections_when_the_check_fails_for_one(connections, frozen_now, caplog):
    """The error is logged for the owner's connection only, and the next owner's connection is queued as usual"""
    await _link_on(connections[0], "ACT-one")
    await _link_on(connections[1], "ACT-two")
    await _make_due(connections[0], frozen_now)
    await _make_due(connections[1], frozen_now)

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        if request.user_id == connections[0].owner_id:
            raise ConnectionError("The check failed")
        return None

    set_sync_interval_check(check)

    await enqueue_due_work()

    async with TestSession() as session:
        queued_for = set(await session.scalars(select(BankSyncJob.connection_id)))
    assert queued_for == {connections[1].id}
    assert f"Queueing a scheduled sync of bank connection {connections[0].id} failed" in caplog.text


async def test_a_job_whose_check_fails_ends_as_failed_rather_than_staying_unfinished(connections, frozen_now, returns_both):
    """A job asks the check before it starts and again as it ends, and failing both times still records the failure"""
    await _link_on(connections[0], "ACT-one")
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        raise ConnectionError("The check failed")

    set_sync_interval_check(check)

    await _run_jobs_until_none_is_due()

    async with TestSession() as session:
        statuses = list(await session.scalars(select(BankSyncJob.status).where(BankSyncJob.kind == BankSyncJobKind.SCHEDULED)))
    assert statuses == ["failed"]


async def _mark_importing(link: BankAccountLink) -> None:
    """Make the link's first import still run"""
    async with TestSession() as session:
        await session.execute(update(BankAccountLink).where(BankAccountLink.id == link.id).values(importing=True))
        await session.commit()


# What the user began that a pause never holds: Sync now, a first import, and the retry of the listing a
# link flow asked for or of an import that is still running
_USER_BEGUN = [
    pytest.param(BankSyncJobKind.MANUAL, {}, False, id="sync-now"),
    pytest.param(BankSyncJobKind.INITIAL, {}, False, id="first-import"),
    pytest.param(BankSyncJobKind.RETRY, {"discover": True}, False, id="retry-of-a-listing-the-link-flow-asked-for"),
    pytest.param(BankSyncJobKind.RETRY, {}, True, id="retry-of-an-import-still-running"),
]


@pytest.mark.parametrize(("kind", "values", "importing"), _USER_BEGUN)
async def test_work_the_user_began_runs_during_a_pause_and_leaves_the_links_due_at_once(
    connections, frozen_now, returns_both, kind, values, importing
):
    """The job is never held back, and it leaves the link and connection due at once

    Nothing is queued after it
    """
    link = await _link_on(connections[0], "ACT-one")
    if importing:
        await _mark_importing(link)
    if kind == BankSyncJobKind.MANUAL:
        values = {**values, "requested_link_ids": [link.id]}
    await _seed_job(connections[0], kind, **values)
    _answer_for({connections[0].owner_id: SyncPause()})

    await _run_jobs_until_none_is_due()
    await enqueue_due_work()

    assert (await _attempts(link))[0][:2] == (frozen_now, frozen_now), "the sync fetched and recorded a successful attempt"
    assert (await _attempts(link))[0][4] == frozen_now
    assert await _next_sync_at(connections[0]) == frozen_now
    assert await _queued_kinds() == [kind]


@pytest.mark.parametrize("kind", [BankSyncJobKind.MANUAL, BankSyncJobKind.INITIAL, BankSyncJobKind.RETRY])
async def test_a_check_that_fails_does_not_stop_work_the_user_began(connections, frozen_now, returns_both, kind):
    """Only a scheduled job needs the answer to start, so Sync now, a first import and a retry sync while the check is down"""
    link = await _link_on(connections[0], "ACT-one")
    requested = [link.id] if kind == BankSyncJobKind.MANUAL else None
    await _seed_job(connections[0], kind, requested_link_ids=requested)

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        raise ConnectionError("The check failed")

    set_sync_interval_check(check)

    await _run_jobs_until_none_is_due()

    assert (await _attempts(link))[0][:2] == (frozen_now, frozen_now)
    async with TestSession() as session:
        statuses = list(await session.scalars(select(BankSyncJob.status)))
    assert statuses == ["succeeded"]


@pytest.mark.usefixtures("day_later")
@pytest.mark.parametrize(
    ("answer", "waits"),
    [(_THREE_DAYS, _THREE_DAYS + _LONGEST_WAIT), (SyncPause(), timedelta(0))],
    ids=["a three day gap", "a pause"],
)
async def test_an_attempt_the_allowance_check_held_back_waits_the_owners_gap_and_not_a_day(
    connections, frozen_now, fake_provider, answer, waits
):
    """Sync now brings a new item the allowance check refuses, so nothing is stored and the link next syncs by the owner's check

    A gap sets the next sync that far ahead plus the random wait, and a pause leaves the link due at once.
    Either way no retry series starts, since retrying within the day meets the same answer
    """
    link = await _link_on(connections[0], "ACT-one")
    _KNOWN_BANK_IDS.add("TRN-coffee")
    coffee = ProviderRecord(
        external_id="TRN-coffee",
        date=date(2026, 10, 2),
        amount=-450,
        raw_amount="-4.50",
        description="POS 4411 COFFEE",
        pending=False,
        note="POS 4411 COFFEE",
        merchant=None,
    )
    fake_provider.outcomes = [FetchResult(accounts=(_bank_account("ACT-one", records=[coffee]),))]
    await _seed_job(connections[0], BankSyncJobKind.MANUAL, requested_link_ids=[link.id])
    install_check(refused={AllowanceKind.TRANSACTION})
    _answer_for({connections[0].owner_id: answer})

    await _run_jobs_until_none_is_due()

    [(_, _, reason, retry_count, next_attempt_at)] = await _attempts(link)
    assert (reason, retry_count) == (ALLOWANCE_REASON, 0)
    assert next_attempt_at == frozen_now + waits
    assert await _next_sync_at(connections[0]) == frozen_now + waits
    assert await _queued_kinds() == [BankSyncJobKind.MANUAL], "a held back attempt queued a retry"


async def test_a_scheduled_job_of_an_owner_refused_bank_sync_ends_quietly_even_when_the_interval_check_fails(
    connections, frozen_now, returns_both, fake_provider: FakeProviderAdapter, sent_action_emails
):
    """The allowance is asked before the interval check, as a scan asks them, so a refused owner's job never depends on the check being up"""
    link = await _link_on(connections[0], "ACT-one")
    before = await _attempts(link)
    await _seed_job(connections[0], BankSyncJobKind.SCHEDULED)
    install_check(refused={AllowanceKind.BANK_SYNC})

    async def check(request: SyncIntervalRequest) -> timedelta | SyncPause | None:
        raise ConnectionError("The check failed")

    set_sync_interval_check(check)

    await _run_jobs_until_none_is_due()

    async with TestSession() as session:
        outcomes = list(await session.execute(select(BankSyncJob.kind, BankSyncJob.status)))
    assert outcomes == [(BankSyncJobKind.SCHEDULED, "succeeded")]
    assert fake_provider.fetches == []
    assert await _attempts(link) == before
    assert sent_action_emails == []
