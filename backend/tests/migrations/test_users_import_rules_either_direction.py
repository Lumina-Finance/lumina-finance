"""The migration that adds whether import rules set categories in either direction

A user from before it starts with it on, as a new user does. These tests catch the migration starting
anyone with it off or unset, and a rollback that can't be upgraded again. Seeding is plain SQL, so a
later change to a model can't break the insert into a database built only up to the revision under test
"""

from uuid import UUID

from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import (
    _create_engine_for_database,
    _drop_database,
    _recreate_database,
    _run_alembic,
    _run_alembic_upgrade,
)

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_users_either_direction"
_BEFORE_REVISION = "a7d3e9b2c6f4"
_EITHER_DIRECTION_REVISION = "d2f7b4a9c613"
_USER_ID = UUID("11111111-1111-4111-8111-111111111111")

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user_id, 'rules@example.com', 'Rules', 'America/Toronto', 'CAD')",
)


async def _run(*statements: str) -> list[tuple]:
    """Run statements against the generated database in one transaction and return the rows of the last"""
    engine = _create_engine_for_database(_DATABASE_NAME)
    try:
        async with engine.begin() as connection:
            result = None
            for statement in statements:
                result = await connection.execute(text(statement), {"user_id": _USER_ID})
            return [tuple(row) for row in result] if result is not None and result.returns_rows else []
    finally:
        await engine.dispose()


async def test_the_migration_starts_every_user_with_either_direction_on_and_its_rollback_upgrades_again():
    """An existing user has it on, and a rollback drops the choice and upgrades again to on"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
        await _run(*_SEED)

        _run_alembic_upgrade(_DATABASE_NAME, revision=_EITHER_DIRECTION_REVISION)

        assert await _run("SELECT import_rules_either_direction FROM users") == [(True,)]
        await _run("UPDATE users SET import_rules_either_direction = false")

        rolled_back = _run_alembic(_DATABASE_NAME, "downgrade", _BEFORE_REVISION)

        assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
        columns = await _run("SELECT column_name FROM information_schema.columns WHERE table_name = 'users'")
        assert ("import_rules_either_direction",) not in columns

        _run_alembic_upgrade(_DATABASE_NAME, revision=_EITHER_DIRECTION_REVISION)
        assert await _run("SELECT import_rules_either_direction FROM users") == [(True,)]
    finally:
        await _drop_database(_DATABASE_NAME)
