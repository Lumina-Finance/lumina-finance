import asyncio
from collections.abc import Iterator
from datetime import datetime, timedelta

import pytest
from freezegun import freeze_time

from app.encryption import encrypt
from app.models.bank_connection import BankConnection
from app.models.currency import Currency
from app.models.user import User
from app.services.bank_sync import schedule, sync, worker
from tests.conftest import ScopedSession, TestSession
from tests.routes.support.bank_sync_helpers import _build_bank_connection, _build_user
from tests.services.bank_sync.fake_provider import FakeProviderAdapter
from tests.services.bank_sync.stand_ins import FROZEN_LOCAL_TIME, FROZEN_NOW
from tests.services.bank_sync.support import _CREDENTIAL


@pytest.fixture(autouse=True)
def bank_provider(fake_provider) -> FakeProviderAdapter:
    """Offer the fake provider to every bank sync service test, as a server with bank sync offers its providers"""
    return fake_provider


@pytest.fixture(autouse=True)
def sent_action_emails(sent_action_emails) -> list:
    """Record every email a bank sync test sends, so none reaches whichever sender the test process installed"""
    return sent_action_emails


@pytest.fixture
def worker_sessions(monkeypatch) -> None:
    """Open the worker's and the job runner's sessions on this test run's database as the app role, as production opens them"""
    monkeypatch.setattr(worker, "async_session", ScopedSession)
    monkeypatch.setattr(sync, "async_session", ScopedSession)


@pytest.fixture
async def connections() -> list[BankConnection]:
    """Commit four connections, each with its own owner, so the worker's sessions can see them"""
    async with TestSession() as session:
        session.add(Currency(id="CAD", name="Canadian Dollar", symbol="$", minor_unit_exponent=2))
        await session.flush()
        users = [_build_user(f"owner{index}@example.com") for index in range(4)]
        session.add_all(users)
        await session.flush()
        built = [_build_bank_connection(user.id) for user in users]
        session.add_all(built)
        await session.commit()
    return built


@pytest.fixture
async def connection(connections, frozen_now) -> BankConnection:
    """The first owner's connection, with a credential the job can read, listed an hour ago, and its owner in Brisbane

    The owner's daily sync time is 1 pm, the frozen clock's time there, so a sync started at the
    frozen time next runs a day on
    """
    async with TestSession() as session:
        stored = await session.get(BankConnection, connections[0].id)
        stored.credential_encrypted = encrypt(_CREDENTIAL)
        stored.discovered_at = frozen_now - timedelta(hours=1)
        owner = await session.get(User, stored.owner_id)
        owner.tz = "Australia/Brisbane"
        owner.bank_sync_time = FROZEN_LOCAL_TIME
        await session.commit()
    return stored


@pytest.fixture
def day_later(monkeypatch) -> timedelta:
    """Draw every daily sync's random wait at its longest, so a sync started at the owner's daily sync time next runs 24 and a half hours on

    Returns:
        How long after a sync starts the links it brought up to date next sync
    """
    monkeypatch.setattr(schedule, "randbelow", lambda limit: limit - 1)
    return timedelta(hours=24, minutes=30)


class JobTimeLimits:
    """The time limit of each runner's latest job, kept by the task running it, since several runners run jobs at once"""

    def __init__(self) -> None:
        """Start with no job started"""
        self.running: dict[asyncio.Task, asyncio.Timeout] = {}

    def end_running(self) -> None:
        """End a job's time limit now, as though the job had run for all of it

        Called from inside a job, it ends that job's limit. Called from the test itself, it ends the
        limit of the one job started, and fails when more than one was
        """
        limit = self.running.get(asyncio.current_task())
        if limit is None:
            assert len(self.running) == 1, "Ending a time limit from the test itself needs exactly one job started"
            (limit,) = self.running.values()
        limit.reschedule(asyncio.get_running_loop().time())


@pytest.fixture
def job_time_limits(monkeypatch) -> JobTimeLimits:
    """Hand the test each job's time limit, to end once the job reaches the state the test needs

    Each limit keeps its real length, so a slow host can't end a job before that state, and no test
    waits one out. The worker's limits are told apart from other timeouts by their length
    """
    limits = JobTimeLimits()
    start_timeout = asyncio.timeout

    def timeout(delay: float | None) -> asyncio.Timeout:
        started = start_timeout(delay)
        if delay == worker.JOB_TIME_LIMIT.total_seconds():
            limits.running[asyncio.current_task()] = started
        return started

    monkeypatch.setattr(asyncio, "timeout", timeout)
    return limits


@pytest.fixture
def frozen_now() -> Iterator[datetime]:
    """Freeze the clock at FROZEN_NOW, leaving asyncio's own clock running so timeouts still fire"""
    with freeze_time(FROZEN_NOW, real_asyncio=True):
        yield FROZEN_NOW
