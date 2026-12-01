"""The migration that records how each session signed in marks every existing session as not recorded

These tests catch the upgrade giving an existing session the recorded mark, so the server ends or keeps it on
a guess, a new session starting without the recorded mark, a link's removal ending the session that signed in
through it, and a rollback that can't be upgraded again. Seeding is plain SQL, so a later change to a model
can't break the insert into a database built only up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_session_sign_in_record"
_REVISION = "d9a4c7e1b3f8"
_PREVIOUS_REVISION = "e4b8d2f6a1c3"

_OLD_SESSION = "44444444-4444-4444-8444-444444444444"
_NEW_SESSION = "55555555-5555-4555-8555-555555555555"
_LINK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES "
    "('11111111-1111-4111-8111-111111111111', 'first@example.com', 'First', 'America/Toronto', 'CAD')",
    "INSERT INTO auth_sessions (id, user_id, expires_at) VALUES "
    "('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', now() + interval '1 day')",
)

# A session made after the upgrade, through a link that is then removed
_NEW_SESSION_THROUGH_LINK = (
    "INSERT INTO oidc_providers (id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) VALUES "
    "('55555555-0000-4555-8555-555555555555', 'idp', 'Provider', 'https://idp.example.test', 'client', 'sealed', 'openid email', true)",
    "INSERT INTO oidc_identities (id, user_id, provider_id, issuer, subject, email) VALUES "
    "('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', '55555555-0000-4555-8555-555555555555', "
    "'https://idp.example.test', 'alex', 'first@example.com')",
    "INSERT INTO auth_sessions (id, user_id, expires_at, oidc_identity_id) VALUES "
    "('55555555-5555-4555-8555-555555555555', '11111111-1111-4111-8111-111111111111', now() + interval '1 day', "
    "'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')",
)
_SESSIONS = "SELECT id::text, oidc_identity_id::text, is_sign_in_recorded FROM auth_sessions ORDER BY id"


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


async def test_upgrade_marks_existing_sessions_not_recorded_and_new_ones_recorded(database):
    """The session from before has no record of how it signed in, and a session made after is recorded"""
    _run_alembic_upgrade(database, revision=_REVISION)
    await _run(*_NEW_SESSION_THROUGH_LINK)

    assert await _run(_SESSIONS) == [(_OLD_SESSION, None, False), (_NEW_SESSION, _LINK, True)]


async def test_removing_a_link_leaves_the_session_that_signed_in_through_it(database):
    """The link going away clears the session's link and keeps the session, still recorded"""
    _run_alembic_upgrade(database, revision=_REVISION)
    await _run(*_NEW_SESSION_THROUGH_LINK)

    await _run("DELETE FROM oidc_identities")

    assert await _run(_SESSIONS) == [(_OLD_SESSION, None, False), (_NEW_SESSION, None, True)]


async def test_downgrade_keeps_the_sessions_and_upgrades_again_marking_them_not_recorded(database):
    """The rollback drops the record and signs no one out, and the next upgrade marks every session not recorded"""
    _run_alembic_upgrade(database, revision=_REVISION)
    rolled_back = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr

    assert await _run("SELECT id::text FROM auth_sessions") == [(_OLD_SESSION,)]

    _run_alembic_upgrade(database, revision=_REVISION)

    assert await _run(_SESSIONS) == [(_OLD_SESSION, None, False)]
