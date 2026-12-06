import asyncio
import logging
import os
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timedelta
from types import ModuleType, SimpleNamespace
from uuid import uuid4

import pytest
from hypothesis import settings
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool, Pool

import app.export_ceiling_hook as export_ceiling_hook
import app.profile_deletion_hook as profile_deletion_hook
import app.read_only_hook as read_only_hook
from app import account_creation_hook, allowance_hook, email_change_hook, request_hook, sign_in_check_hook
from app import valkey_store as store_module
from app.abuse_log import abuse_log
from app.account_creation_hook import AccountCreation, observe_account_creations
from app.config.database import APP_DB_USER, MIGRATOR_DB_USER
from app.config.env import require
from app.database import stamp_request_identity
from app.db.credentials import resolve_role_password
from app.db.rls import apply_rls
from app.email_change_hook import EmailChange, observe_email_changes
from app.models import import_all_models
from app.models.base import Base
from app.profile_deletion_hook import ProfileDeletion, observe_profile_deletions
from app.request_hook import RequestRecord, observe_requests
from app.services import service_name
from app.services.bank_sync import two_factor_requirement
from app.services.bank_sync.availability import installed_providers
from app.services.categories.defaults import seed_system_categories
from app.services.email import RenderedEmail
from app.services.email import contract as email_contract
from app.services.merchants.defaults import seed_system_merchants
from app.valkey_store import ClusterValkeyStore, ValkeyStore, use_valkey
from tests.services.bank_sync.fake_provider import FakeProviderAdapter, remove_provider, use_adapter
from tests.valkey_fakes import fake_valkey_cluster

# Import all models so Base.metadata has the full schema
import_all_models()

# The real two-factor rule for bank sync, kept before any test stands in for it
_MEETS_BANK_SYNC_BAR = two_factor_requirement.meets_bank_sync_bar

# Every run draws the same examples, so a property passing on one machine passes on every machine
# and a failure in CI reproduces from its log
settings.register_profile("repeatable", derandomize=True)
settings.load_profile("repeatable")

# Database credentials come from .env.test, which points at the isolated test database
DB_HOST = require("DB_HOST")
DB_PORT = require("DB_PORT")
DB_NAME = require("DB_NAME")
DB_USER = require("DB_USER")
DB_PASSWORD = require("DB_PASSWORD")

# Under pytest-xdist each worker gets its own database (e.g. lumina_test_gw0) so workers
# don't trample each other's schema/data. When running sequentially the var is unset and
# we fall back to the plain DB_NAME
_xdist_worker = os.environ.get("PYTEST_XDIST_WORKER")
WORKER_DB_NAME = f"{DB_NAME}_{_xdist_worker}" if _xdist_worker else DB_NAME
TEST_DATABASE_URL = f"postgresql+asyncpg://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{WORKER_DB_NAME}"

# NullPool avoids connection reuse across tests running on different event loops
engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool)
TestSession = async_sessionmaker(engine, expire_on_commit=False)

# A second engine connecting as the runtime app role, which unlike the owner above
# is subject to row-level security. Route tests and the isolation tests run their
# code under this role so the policies are actually enforced
_APP_DATABASE_URL = f"postgresql+asyncpg://{APP_DB_USER}:{resolve_role_password('app', generate=False)}@{DB_HOST}:{DB_PORT}/{WORKER_DB_NAME}"
scoped_engine = create_async_engine(_APP_DATABASE_URL, poolclass=NullPool)
ScopedSession = async_sessionmaker(scoped_engine, expire_on_commit=False)

# Stamp the request identity exactly as production does so the policies read it
event.listen(scoped_engine.sync_engine, "begin", stamp_request_identity)

# A third engine connecting as the migrator role, which owns the schema in a deployment once
# ownership is handed to it, for the maintenance commands that run as that role
_MIGRATOR_PASSWORD = resolve_role_password("migrator", generate=False)
_MIGRATOR_DATABASE_URL = f"postgresql+asyncpg://{MIGRATOR_DB_USER}:{_MIGRATOR_PASSWORD}@{DB_HOST}:{DB_PORT}/{WORKER_DB_NAME}"
migrator_engine = create_async_engine(_MIGRATOR_DATABASE_URL, poolclass=NullPool)


# Whether a connection was taken since the tables were last reset
_database_used = False


@pytest.fixture(scope="session", autouse=True)
async def _setup_schema():
    """Recreate the worker's test DB, then drop and recreate all tables

    Runs once per pytest session (i.e. once per xdist worker). Connects to the
    ``postgres`` maintenance DB with AUTOCOMMIT isolation to drop and recreate
    the worker DB, then recreates the worker's ``public`` schema from metadata.
    Requires the test user to have the ``CREATEDB`` role attribute
    (``ALTER ROLE <user> CREATEDB;``)
    """
    # Sanity-check the worker DB name since it's interpolated into DDL — the
    # identifier can't be passed as a bind parameter. WORKER_DB_NAME is derived
    # from env + xdist's own worker id so this is strictly defensive
    if not all(c.isalnum() or c == "_" for c in WORKER_DB_NAME):
        raise RuntimeError(f"Unsafe worker DB name: {WORKER_DB_NAME!r}")

    maintenance_url = f"postgresql+asyncpg://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/postgres"
    maintenance_engine = create_async_engine(maintenance_url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
    try:
        async with maintenance_engine.connect() as conn:
            # Starting from a new database puts every run on the same path as the
            # first one. Reusing it leaves the previous run's objects for the schema
            # drop below to lock, and across parallel workers that exhausts the
            # cluster's lock table. Connections a dead run left open are closed first, and only
            # client ones: an autovacuum worker may be cleaning the database, it runs as a superuser
            # this role may not terminate, so FORCE would fail on it, while the drop stops it by itself
            await conn.execute(
                text(
                    """
                    SELECT pg_terminate_backend(pid)
                    FROM pg_stat_activity
                    WHERE datname = :database_name
                      AND pid <> pg_backend_pid()
                      AND backend_type = 'client backend'
                    """,
                ),
                {"database_name": WORKER_DB_NAME},
            )
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{WORKER_DB_NAME}"'))
            await conn.execute(text(f'CREATE DATABASE "{WORKER_DB_NAME}"'))
    finally:
        await maintenance_engine.dispose()

    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
        await conn.run_sync(Base.metadata.create_all)
        # Apply the same row-level security the migration installs so tests run
        # against the production schema, not a policy-free copy
        await conn.run_sync(apply_rls)

        # Recreating the public schema drops the schema-level grant the provisioner
        # gives the app role, so restore it for tests that connect as that role
        await conn.execute(text(f'GRANT USAGE ON SCHEMA public TO "{APP_DB_USER}"'))

    await _reset_tables()


@event.listens_for(Pool, "checkout")
def _note_database_use(*_) -> None:
    """Record that a connection was taken, through any engine a test or fixture uses"""
    global _database_used
    _database_used = True


async def _reset_tables() -> None:
    """Empty every table and seed the system categories and merchants, as a new database has them"""
    global _database_used
    async with TestSession() as session:
        await session.execute(text("TRUNCATE " + ", ".join(t.name for t in reversed(Base.metadata.sorted_tables)) + " CASCADE"))
        await seed_system_categories(session)
        await seed_system_merchants(session)
        await session.commit()

    # The reset's own connections don't count as a test's use
    _database_used = False


async def _cancel_started_since(earlier: set[asyncio.Task]) -> None:
    """Cancel the tasks started after the given ones were running, and wait for them to stop

    A test that fails while its requests wait behind a lock leaves them running, and each holds the
    locks it took until it answers. The reset would then wait behind those locks, or a request would
    write into the tables as the reset empties them
    """
    started = asyncio.all_tasks() - earlier - {asyncio.current_task()}
    for task in started:
        task.cancel()
    await asyncio.gather(*started, return_exceptions=True)


@pytest.fixture(autouse=True)
async def clean_tables():
    """Leave the tables as a new database has them, after any test that used the database

    The reset runs after the test rather than before it, so a test that never opens a connection,
    such as a calculation, pays nothing, and every test still starts from the state the first one
    does. The state before the first test is set up with the schema. The tasks the test left running
    are cancelled before the reset, because the reset needs every table free of their locks
    """
    running = asyncio.all_tasks()
    yield
    await _cancel_started_since(running)
    if _database_used:
        await _reset_tables()


@pytest.fixture(autouse=True)
def unset_service_name(monkeypatch):
    """Start each test with no service name set, and put back whatever a test sets afterwards"""
    monkeypatch.setattr(service_name, "_service_name", None)


@pytest.fixture(autouse=True)
def no_allowance_check(monkeypatch):
    """Start each test with no allowance check installed, as a server nobody installed one on has, and put back whatever a test installs"""
    monkeypatch.setattr(allowance_hook, "_check", None)


@pytest.fixture(autouse=True)
def no_sign_in_check(monkeypatch):
    """Start each test with no sign-in check installed, as a server nobody installed one on has, and put back whatever a test installs"""
    monkeypatch.setattr(sign_in_check_hook, "_check", None)


@pytest.fixture(autouse=True)
def no_sync_interval_check(monkeypatch):
    """Start each test with no sync interval check installed, as a server nobody installed one on has, and put back whatever a test installs"""
    monkeypatch.setattr("app.sync_interval_hook._check", None)


@pytest.fixture(autouse=True)
def no_export_ceilings(monkeypatch):
    """Start each test with no export ceilings set, as a server nobody set any on has, and put back whatever a test sets"""
    monkeypatch.setattr(export_ceiling_hook, "_full_export_rows", None)
    monkeypatch.setattr(export_ceiling_hook, "_csv_export_rows", None)


@pytest.fixture(autouse=True)
def no_read_only_check(monkeypatch):
    """Start each test with no read-only check installed, as a server nobody installed one on has, and put back whatever a test installs"""
    monkeypatch.setattr(read_only_hook, "_check", None)


@pytest.fixture(autouse=True)
def two_factor_assumed(monkeypatch):
    """Treat every account as protected well enough for bank sync, so a bank test needn't set up a second factor first

    A test of the two-factor rule itself asks for `two_factor_rule`, which puts the real rule back
    """

    async def protected(*_args, **_kwargs) -> bool:
        return True

    monkeypatch.setattr(two_factor_requirement, "meets_bank_sync_bar", protected)


@pytest.fixture
def two_factor_rule(two_factor_assumed, monkeypatch):
    """Ask the real two-factor rule for bank sync, worked out from the account's factors and sign-in links"""
    monkeypatch.setattr(two_factor_requirement, "meets_bank_sync_bar", _MEETS_BANK_SYNC_BAR)


@pytest.fixture(autouse=True)
def no_unlink_check(monkeypatch):
    """Start each test with no unlink check installed, and put back whatever a test installs"""
    monkeypatch.setattr("app.unlink_check_hook._check", None)


@pytest.fixture
def environment_naming_another_service(monkeypatch):
    """Fill the environment with variables that name another service, which no code may read as the service's name"""
    for variable in ("SERVICE_NAME", "APP_NAME", "EMAIL_SENDER_NAME", "WEBAUTHN_RP_NAME"):
        monkeypatch.setenv(variable, "Another Service")


@pytest.fixture
def freeze_now(monkeypatch) -> Callable[[ModuleType, datetime], None]:
    """Return a function that makes one module's datetime.now answer a fixed moment

    The module must import the datetime class by name, which is what the function replaces
    """

    def freeze(module: ModuleType, moment: datetime) -> None:
        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return moment.astimezone(tz) if tz else moment

        monkeypatch.setattr(module, "datetime", FixedDateTime)

    return freeze


# Far above any pause a loaded test host produces. The real timeouts are a few tenths of a second,
# and a busy host sometimes stalls past them
_HEALTHY_STORE_TIMEOUT_SECONDS = 30.0


@contextmanager
def _unhurried_store_timeouts() -> Iterator[None]:
    """Let a store over a healthy server wait through a stall of the test host

    A timeout counts as a failure and a failure makes the store answer every call as a miss for 30
    seconds, so a test of what a healthy store keeps would read an empty cache. The tests of the
    timeouts themselves build their stores outside the fixtures that use this, and keep the real
    values. The client reads its timeouts when it is built and the cluster store reads its deadline on
    every command, so this holds from before the store is built until after it is closed
    """
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(store_module, "OPERATION_TIMEOUT_SECONDS", _HEALTHY_STORE_TIMEOUT_SECONDS)
        patch.setattr(store_module, "CLUSTER_COMMAND_DEADLINE_SECONDS", _HEALTHY_STORE_TIMEOUT_SECONDS)
        yield


@asynccontextmanager
async def _test_valkey_store() -> AsyncIterator[ValkeyStore]:
    """Open a store over the test ValKey, and delete the test's keys afterwards"""
    with _unhurried_store_timeouts():
        store = ValkeyStore.from_url(require("TEST_VALKEY_URL"), namespace=f"test-{uuid4().hex}:")
        try:
            yield store
        finally:
            try:
                keys = [key async for key in store.client.scan_iter(match=store.namespace + "*")]
                if keys:
                    await store.client.delete(*keys)
            finally:
                await store.aclose()


@asynccontextmanager
async def _test_cluster_valkey_store() -> AsyncIterator[ClusterValkeyStore]:
    """Open a store over a cluster kept in memory, and drop the cluster with the test"""
    with _unhurried_store_timeouts():
        async with fake_valkey_cluster() as cluster:
            store = ClusterValkeyStore.from_url(cluster.url, namespace=f"test-{uuid4().hex}:")
            try:
                yield store
            finally:
                await store.aclose()


@pytest.fixture
async def valkey_store() -> AsyncIterator[ValkeyStore]:
    """A store over the test ValKey, under a namespace of its own so no test sees another's keys

    Not published to the app, so code under test that finds its store through get_valkey still runs
    without a cache. A missing or unreachable test ValKey fails the tests that ask for it. The test's
    keys are deleted afterwards, since some are stored for months and the test ValKey is shared
    """
    async with _test_valkey_store() as store:
        yield store


@pytest.fixture(params=["single server", "cluster"])
async def each_valkey_store(request) -> AsyncIterator[ValkeyStore]:
    """A store over the test ValKey, then one over a cluster, for a test of what both must do alike

    The test ValKey is one server that does not speak the cluster protocol, so the cluster is two
    machines that do, kept in memory. Neither store is published to the app
    """
    async with _test_valkey_store() if request.param == "single server" else _test_cluster_valkey_store() as store:
        yield store


@pytest.fixture
async def published_valkey(valkey_store: ValkeyStore) -> AsyncIterator[ValkeyStore]:
    """The test store, published as the app's cache for the length of the test

    The test client does not run the app's lifespan, which is what publishes the store in production
    """
    async with use_valkey(valkey_store):
        yield valkey_store


@pytest.fixture
async def published_cluster_valkey() -> AsyncIterator[ClusterValkeyStore]:
    """A store over a cluster kept in memory, published as the app's cache for the length of the test"""
    async with _test_cluster_valkey_store() as store, use_valkey(store):
        yield store


@pytest.fixture
def request_records(monkeypatch) -> Iterator[list[RequestRecord]]:
    """The records of the requests answered during the test, as the request observers receive them

    The observers the app registers stay in place, and the one added here is removed afterwards
    """
    monkeypatch.setattr(request_hook, "_observers", list(request_hook._observers))
    records: list[RequestRecord] = []
    observe_requests(records.append)
    yield records


@pytest.fixture
def email_changes(monkeypatch) -> list[EmailChange]:
    """The email changes announced during the test, as the observers receive them

    The observers the app registers stay in place, and the one added here is removed afterwards
    """
    monkeypatch.setattr(email_change_hook, "_observers", list(email_change_hook._observers))
    changes: list[EmailChange] = []
    observe_email_changes(changes.append)
    return changes


@pytest.fixture
def account_creations(monkeypatch) -> list[AccountCreation]:
    """The account creations announced during the test, as the observers receive them

    The observers the app registers stay in place, and the one added here is removed afterwards
    """
    monkeypatch.setattr(account_creation_hook, "_observers", list(account_creation_hook._observers))
    creations: list[AccountCreation] = []
    observe_account_creations(creations.append)
    return creations


@pytest.fixture
def profile_deletion_wait(monkeypatch) -> Callable[[timedelta], None]:
    """Return the setter for how long a profile deletion waits, with the wait restored after the test"""
    monkeypatch.setattr(profile_deletion_hook, "_wait", profile_deletion_hook._wait)
    return profile_deletion_hook.set_profile_deletion_wait


@pytest.fixture
def profile_deletions(monkeypatch) -> list[ProfileDeletion]:
    """The profile deletions announced during the test, as the observers receive them

    The observers the app registers stay in place, and the one added here is removed afterwards
    """
    monkeypatch.setattr(profile_deletion_hook, "_observers", list(profile_deletion_hook._observers))
    deletions: list[ProfileDeletion] = []
    observe_profile_deletions(deletions.append)
    return deletions


@pytest.fixture
def abuse_log_lines() -> Iterator[list[str]]:
    """The abuse log lines written during the test, as the raw text of each

    Read through a handler of its own because the abuse log writes straight to standard output and
    does not propagate to the root logger, where the log capture fixture listens
    """
    lines: list[str] = []

    class _Collector(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            lines.append(record.getMessage())

    collector = _Collector()
    abuse_log.addHandler(collector)
    try:
        yield lines
    finally:
        abuse_log.removeHandler(collector)


@pytest.fixture(autouse=True)
def no_bank_provider(monkeypatch) -> None:
    """Leave every provider out, as a server offering no bank sync has none, so a test reads the same whichever provider folders the server has

    A bank test installs the fake provider over this, and a provider's own tests install it again
    """
    for provider_id in list(installed_providers()):
        remove_provider(monkeypatch, provider_id)


@pytest.fixture
def fake_provider(no_bank_provider, monkeypatch) -> FakeProviderAdapter:
    """Install the scripted fake provider, enabled and offered, as the only provider. Every bank sync test's connections use it"""
    adapter = FakeProviderAdapter()
    use_adapter(monkeypatch, adapter)
    return adapter


@pytest.fixture
def sent_action_emails(monkeypatch) -> list[tuple[str, RenderedEmail]]:
    """Each email sent while the test runs, as its recipient and message, recorded by a sender installed in place of the configured one"""
    sent = []

    async def record(recipient: str, message: RenderedEmail) -> None:
        sent.append((recipient, message))

    monkeypatch.setattr(email_contract, "_active_sender", SimpleNamespace(send=record))
    return sent
