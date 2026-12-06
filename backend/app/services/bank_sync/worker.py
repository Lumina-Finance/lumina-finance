"""Running bank sync jobs: the checks before any work, the two operations every runner calls, and the worker's loop

The checks, enqueueing due work and running jobs are each callable on their own and keep nothing
between calls. The worker makes the checks once as it starts, and its loop calls the two operations on
a cadence of its own. Any other caller does the same on its own schedule. Each operation sees across
users only through the worker's definer functions, and runs everything else as the owning user under
row-level security
"""

import asyncio
import contextlib
import functools
import logging
import signal
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, ProgrammingError
from sqlalchemy.ext.asyncio import AsyncConnection

from app.allowance_hook import AllowanceKind
from app.config.bank_sync import BANK_SYNC_WORKER_CONCURRENCY
from app.database import acting_as, async_session, engine, verify_app_role_is_unprivileged
from app.db.database_keys import verify_database_keys
from app.db.rls.functions import LIST_DUE_BANK_CONNECTIONS, MIGRATION_REVISIONS, RECORD_BANK_SYNC_SCAN
from app.models import import_all_models
from app.models.bank_sync_job import ProviderErrorKind
from app.services.allowance.require import find_feature_refusal
from app.services.bank_sync import two_factor_requirement
from app.services.bank_sync.availability import enabled_adapters
from app.services.bank_sync.heartbeat import is_sync_worker_running
from app.services.bank_sync.jobs import ClaimedJob, JobNotHeld, claim_bank_sync_job
from app.services.bank_sync.providers.contract import ProviderError
from app.services.bank_sync.providers.registry import run_startup_checks
from app.services.bank_sync.schedule import queue_scheduled_sync
from app.services.bank_sync.sync import fail_sync_job, run_sync_job
from app.services.email import build_email_sender, get_email_sender, is_email_sender_installed, set_email_sender
from app.sync_interval_hook import SyncPause, find_sync_interval

logger = logging.getLogger(__name__)

# A job still running after this long is stopped and recorded as failed. A provider request has no
# overall limit of its own (looking up its host can take 5 seconds, each address it tries 5 more
# and each read 30), so this is what ends a job well inside the 10-minute lease its claim sets,
# before a later attempt could claim it
JOB_TIME_LIMIT = timedelta(minutes=5)

# A job is claimed again only when whatever ran it stopped without finishing it, such as a worker
# restarting mid-job. One that stops its runner every time would otherwise be claimed again every
# 10 minutes for good, spending a provider request each time and holding back the connection's
# queued job, so after this many attempts it is recorded as failed instead of run
MAX_JOB_ATTEMPTS = 3

# The worker's fixed cadence: how often it scans for due work, how often it checks
# for a queued job while it has none to run, and how often it tries the database while waiting
# to start
_SCAN_INTERVAL = timedelta(minutes=5)
_CLAIM_INTERVAL = timedelta(seconds=5)
_START_RETRY_INTERVAL = timedelta(seconds=5)

_ALEMBIC_INI = Path(__file__).resolve().parents[3] / "alembic.ini"

_TIMED_OUT = ProviderError(ProviderErrorKind.TEMPORARY, f"The sync took longer than {JOB_TIME_LIMIT.seconds // 60} minutes")
_STOPPED_BY_AN_ERROR = ProviderError(ProviderErrorKind.UNKNOWN, "The sync stopped because of an unexpected error")
_INTERRUPTED_TOO_OFTEN = ProviderError(ProviderErrorKind.UNKNOWN, f"The sync was interrupted {MAX_JOB_ATTEMPTS} times")


async def verify_ready_to_sync() -> None:
    """Refuse unless it is safe to run bank sync work now, checking everything the worker checks before it starts

    It changes nothing, so a runner calls it at the start of every run, and stops the run when it
    raises. It never waits: a database another release migrated is refused at once, and the work is
    left for a later run

    Raises:
        RuntimeError: A bank provider refuses one of its settings, the connection could bypass
            row-level security, the database isn't migrated to exactly this release, or the
            encryption key or bank transaction hash key isn't the one the database was made with
    """
    run_startup_checks()
    await verify_app_role_is_unprivileged()
    not_migrated = (
        f"Refusing to sync: the database isn't migrated to this release. This release ships revision {', '.join(sorted(_shipped_heads()))}"
    )
    try:
        async with engine.connect() as connection:
            found = await _database_revisions(connection)
    except ProgrammingError as error:
        # A database migrated by a release older than the function reading the revisions can't say
        # which it is at. A database that can't be reached raises its own error rather than this one
        raise RuntimeError(f"{not_migrated}, and the database's revision can't be read: {error.orig}") from error
    if found != _shipped_heads():
        raise RuntimeError(f"{not_migrated}, and the database is at {', '.join(sorted(found)) or 'no revision'}")
    await verify_database_keys()


async def enqueue_due_work() -> None:
    """Queue a scheduled sync for each connection due one, then stamp the heartbeat

    The due list comes through a definer function, since only the worker sees across users, and
    each sync is queued as its connection's owner, for once a request is free, merging into any job
    already queued for it, as the schedule module describes. A connection that fails to queue is
    logged and skipped, so the rest are still queued and the heartbeat still stamped. A connection
    whose owner the allowance check refuses bank sync, whose owner's account lacks two-factor
    sign-in, or whose syncing the sync interval check pauses, is skipped quietly. The two-factor and
    interval checks are asked once for each owner in a scan
    """
    now = datetime.now(UTC)
    async with async_session() as db:
        due = (await db.execute(text(f"SELECT connection_id, owner_id FROM {LIST_DUE_BANK_CONNECTIONS}(:now)"), {"now": now})).all()  # noqa: S608

    meets_bar: dict[uuid.UUID, bool] = {}
    is_paused: dict[uuid.UUID, bool] = {}
    for connection_id, owner_id in due:
        try:
            with acting_as(owner_id):
                # Left unqueued, and asked again at the next scan. A check that raises falls to the
                # handler below as any other failure of this connection does
                if owner_id not in meets_bar:
                    async with async_session() as db:
                        meets_bar[owner_id] = await two_factor_requirement.meets_bank_sync_bar(db, owner_id)
                if not meets_bar[owner_id]:
                    continue
                if await find_feature_refusal(owner_id, AllowanceKind.BANK_SYNC) is not None:
                    continue
                if owner_id not in is_paused:
                    is_paused[owner_id] = isinstance(await find_sync_interval(owner_id), SyncPause)
                if is_paused[owner_id]:
                    continue
                async with async_session() as db:
                    await queue_scheduled_sync(db, connection_id, now=now)
                    await db.commit()
        except Exception:
            # Best effort per connection: one that can't be queued is listed due again at the next
            # scan, and stopping here would leave every later owner unsynced and the heartbeat stale
            logger.exception("Queueing a scheduled sync of bank connection %s failed", connection_id)

    await _stamp_heartbeat(now)


async def _stamp_heartbeat(now: datetime) -> None:
    """Stamp the heartbeat the provider list and the worker's health check read"""
    async with async_session() as db:
        await db.execute(text(f"SELECT {RECORD_BANK_SYNC_SCAN}(:now)"), {"now": now})
        await db.commit()


async def run_jobs(max_jobs: int, deadline: datetime | None = None) -> int:
    """Claim and run due jobs, up to BANK_SYNC_WORKER_CONCURRENCY at once, and return how many were claimed

    Returns once max_jobs were claimed or none is due. Given a deadline, a job is claimed only while
    its time limit ends by then, so the call returns before the deadline, give or take the moment
    recording a failure takes, and leaves later jobs queued for the next call. The claim never hands
    out a job for a connection that has one running, so one connection's jobs still run one at a time

    Args:
        max_jobs: Most jobs to claim
        deadline: When the caller must have returned, as an aware time, or None to have no limit

    Raises:
        RuntimeError: No email sender is installed, found before any job is claimed, since every
            action-needed email the jobs started would otherwise be lost
        Exception: Claiming a job or recording a job's failure failed. No new claim starts after it,
            and one such failure is raised once every job already running has finished. Any other
            failure in the same call is logged
    """
    get_email_sender()

    # A job's flush resolves foreign keys to tables nothing the sync imports declares, such as the
    # import runs a ledger transaction points to. The app's routes load every model between them, and
    # neither runner of jobs has any
    import_all_models()
    claimed = 0
    # Set once any runner fails, so the others finish the job each is running and claim no more
    failed = False

    async def run_in_turn() -> None:
        """Claim and run jobs one after another until the call's count, its deadline or the due jobs run out"""
        nonlocal claimed, failed
        try:
            while not failed and claimed < max_jobs and (deadline is None or datetime.now(UTC) + JOB_TIME_LIMIT <= deadline):
                # Counted before the claim waits on the database, so runners going at once never claim past max_jobs
                claimed += 1
                async with async_session() as db:
                    job = await claim_bank_sync_job(db)
                    await db.commit()
                if job is None:
                    claimed -= 1
                    return
                await _run_claimed_job(job)
        except BaseException:
            failed = True
            raise

    # A runner that fails leaves the others running, since cancelling them would stop their jobs
    # partway and leave them to be claimed again only once their leases end
    runners = min(BANK_SYNC_WORKER_CONCURRENCY, max_jobs)
    outcomes = await asyncio.gather(*(run_in_turn() for _ in range(runners)), return_exceptions=True)
    failures = [outcome for outcome in outcomes if isinstance(outcome, BaseException)]
    for failure in failures[1:]:
        logger.error("Claiming a bank sync job or recording a job's failure failed", exc_info=failure)
    if failures:
        raise failures[0]
    return claimed


async def _run_claimed_job(job: ClaimedJob) -> None:
    """Run a claimed job as its owner within its time limit, recording it as failed when it can't finish"""
    started_at = datetime.now(UTC)
    with acting_as(job.owner_id):
        if job.attempt > MAX_JOB_ATTEMPTS:
            logger.warning("Bank sync job %s was interrupted %d times, so it is recorded as failed", job.id, MAX_JOB_ATTEMPTS)
            await _fail_job(job, _INTERRUPTED_TOO_OFTEN, started_at=started_at)
            return

        try:
            async with asyncio.timeout(JOB_TIME_LIMIT.total_seconds()) as limit:
                await run_sync_job(job)
        except JobNotHeld:
            logger.info("Bank sync job %s attempt %d lost its lease, so what it found was discarded", job.id, job.attempt)
        except Exception:
            if limit.expired():
                logger.warning("Bank sync job %s ran past its time limit and was stopped", job.id)
                await _fail_job(job, _TIMED_OUT, started_at=started_at)
            else:
                # A job that fails is recorded as failed rather than stopping the jobs after it or
                # leaving it to be claimed again
                logger.exception("Bank sync job %s failed", job.id)
                await _fail_job(job, _STOPPED_BY_AN_ERROR, started_at=started_at)


async def _fail_job(job: ClaimedJob, error: ProviderError, *, started_at: datetime) -> None:
    """Record a job as failed, and the attempt of each link it was syncing, as long as this runner still holds it"""
    try:
        await fail_sync_job(job, error, started_at=started_at)
    except JobNotHeld:
        logger.info("Bank sync job %s attempt %d no longer held, so its failure isn't recorded", job.id, job.attempt)


async def check_worker_health() -> bool:
    """Return whether the heartbeat shows a worker scanning on time, for the worker container's health check

    The check runs as a process of its own, so this closes the database connections it opened
    """
    try:
        async with async_session() as db:
            return await is_sync_worker_running(db, datetime.now(UTC))
    finally:
        await engine.dispose()


async def run_worker() -> None:
    """Run the worker until it is stopped

    Waits until the database is reachable and migrated, makes the checks verify_ready_to_sync
    makes, then scans for due work every 5 minutes while BANK_SYNC_WORKER_CONCURRENCY runners claim
    and run jobs. The claim never hands two runners jobs for one connection. On SIGTERM or SIGINT it
    claims no more jobs, lets each job already running finish within its time limit, and returns.
    It takes over both signals on the running loop, so callers run it in a process of its own.
    Jobs send their action-needed emails through the sender installed before the call, or else the
    one EMAIL_BACKEND names, as the app sends its own. They name the service as set in this process
    before the call

    Raises:
        RuntimeError: verify_ready_to_sync refuses, or, with no sender installed before the call,
            EMAIL_BACKEND names an unknown backend
    """
    # A sender that code outside the app installed before starting the worker stays in place
    if not is_email_sender_installed():
        set_email_sender(build_email_sender())
    await _wait_for_database()
    await verify_ready_to_sync()

    # Installed once the start-up checks have passed, since a stop before then has no job to protect
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    for stop_signal in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(stop_signal, stopping.set)

    # With no provider enabled there is nothing to sync. A worker in a container of its own stays up
    # and keeps its heartbeat, so its health check passes rather than the container restarting
    syncing = bool(enabled_adapters())
    if syncing:
        logger.info("Bank sync worker started, running up to %d jobs at once", BANK_SYNC_WORKER_CONCURRENCY)
    else:
        logger.info("Bank sync worker idle: no bank provider is enabled, so it only keeps its heartbeat")
    try:
        async with asyncio.TaskGroup() as runners:
            if not syncing:
                runners.create_task(_keep_heartbeat(stopping))
            else:
                runners.create_task(_scan_for_due_work(stopping))
                for _ in range(BANK_SYNC_WORKER_CONCURRENCY):
                    runners.create_task(_run_jobs_in_turn(stopping))
    finally:
        await engine.dispose()
    logger.info("Bank sync worker stopped")


async def is_database_migrated(connection: AsyncConnection) -> bool:
    """Return whether the database is migrated to exactly the revisions this release ships

    Args:
        connection: Connection as the app role. It reads the revisions through a definer function
    """
    return await _database_revisions(connection) == _shipped_heads()


async def _database_revisions(connection: AsyncConnection) -> frozenset[str]:
    """Return the migration revisions the database records, read through a definer function the app role may call"""
    return frozenset(await connection.scalars(text(f"SELECT {MIGRATION_REVISIONS}()")))


@functools.cache
def _shipped_heads() -> frozenset[str]:
    """Return the migration heads this release ships, read from its migration scripts"""
    return frozenset(ScriptDirectory.from_config(Config(str(_ALEMBIC_INI))).get_heads())


async def _wait_for_database() -> None:
    """Return once the database is reachable as the app role and migrated to this release

    On a fresh install the app's container creates the database roles and migrates while this
    waits, and after an upgrade it migrates before this release's worker claims anything. Each
    new reason for waiting is logged once
    """
    logged_reason = None
    while True:
        try:
            async with engine.connect() as connection:
                if await is_database_migrated(connection):
                    return
            reason = "the database isn't migrated to this release yet"
        except (OSError, DBAPIError) as error:
            reason = f"the database can't be used yet: {getattr(error, 'orig', error)}"
        if reason != logged_reason:
            logger.info("Bank sync worker waiting to start: %s", reason)
            logged_reason = reason
        await asyncio.sleep(_START_RETRY_INTERVAL.total_seconds())


async def _sleep_unless_stopping(stopping: asyncio.Event, interval: timedelta) -> None:
    """Wait out the interval, or return as soon as the worker is asked to stop"""
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stopping.wait(), interval.total_seconds())


async def _scan_for_due_work(stopping: asyncio.Event) -> None:
    """Scan for due work now and every 5 minutes after, carrying on past a scan that fails, until asked to stop"""
    while not stopping.is_set():
        try:
            await enqueue_due_work()
        except Exception:
            # Best effort: the next scan finds the same connections due, and a worker that keeps
            # failing shows as sync not running once the heartbeat goes stale
            logger.exception("Scanning for due bank syncs failed")
        await _sleep_unless_stopping(stopping, _SCAN_INTERVAL)


async def _keep_heartbeat(stopping: asyncio.Event) -> None:
    """Stamp the heartbeat now and at each scan after, carrying on past a stamp that fails, until asked to stop"""
    while not stopping.is_set():
        try:
            await _stamp_heartbeat(datetime.now(UTC))
        except Exception:
            # Best effort, as a scan is: the next stamp tries again
            logger.exception("Stamping the bank sync heartbeat failed")
        await _sleep_unless_stopping(stopping, _SCAN_INTERVAL)


async def _run_jobs_in_turn(stopping: asyncio.Event) -> None:
    """Run due jobs one after another, checking again every 5 seconds while none is due

    Once asked to stop it claims no more jobs, and the job it is running finishes first, within its
    time limit
    """
    while not stopping.is_set():
        try:
            ran = await run_jobs(1)
        except Exception:
            # Best effort: a job whose failure couldn't be recorded is claimed again once its
            # lease runs out, so the runner carries on rather than stopping the worker
            logger.exception("Claiming a bank sync job failed")
            ran = 0
        if not ran:
            await _sleep_unless_stopping(stopping, _CLAIM_INTERVAL)
