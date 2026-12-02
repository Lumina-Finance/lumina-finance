"""The migration that keeps each session's provider refresh token starts every existing session without one

These tests catch the upgrade giving an existing session a token or check time, so the server would ask a
provider about a session it holds nothing for, and a rollback that signs anyone out or can't be upgraded
again. Seeding is plain SQL, so a later change to a model can't break the insert into a database built only
up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_session_provider_refresh_token"
_REVISION = "b5e2f9a7c4d1"
_PREVIOUS_REVISION = "d9a4c7e1b3f8"

_SESSION = "44444444-4444-4444-8444-444444444444"

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES "
    "('11111111-1111-4111-8111-111111111111', 'first@example.com', 'First', 'America/Toronto', 'CAD')",
    "INSERT INTO auth_sessions (id, user_id, expires_at) VALUES "
    "('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', now() + interval '1 day')",
)


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding one session, and dropped afterwards"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_PREVIOUS_REVISION)
        await _run(*_SEED)
        yield _DATABASE_NAME
    finally:
        await _drop_database(_DATABASE_NAME)


async def _run(*statements: str) -> list[tuple]:
    """Run statements against the database under test in one transaction and return the rows of the last"""
    engine = _create_engine_for_database(_DATABASE_NAME)
    try:
        async with engine.begin() as connection:
            result = None
            for statement in statements:
                result = await connection.execute(text(statement))
            return [tuple(row) for row in result] if result is not None and result.returns_rows else []
    finally:
        await engine.dispose()


async def test_upgrade_leaves_existing_sessions_without_a_token_and_rolls_back_keeping_them(database):
    """The session from before has no token or check time, survives the rollback, and upgrades again without one"""
    _run_alembic_upgrade(database, revision=_REVISION)
    sessions = "SELECT id::text, provider_refresh_token, provider_checked_at FROM auth_sessions"
    assert await _run(sessions) == [(_SESSION, None, None)]

    rolled_back = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run("SELECT id::text FROM auth_sessions") == [(_SESSION,)], "the rollback signs no one out"

    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(sessions) == [(_SESSION, None, None)]
