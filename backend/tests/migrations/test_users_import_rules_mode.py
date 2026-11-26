"""The migration that adds the choice of when import rules apply

A user from before it keeps the behaviour they had, which is rules filling in each import
automatically. These tests catch the migration starting anyone on another choice, the database taking
a value the app doesn't offer, and a rollback that can't be upgraded again. Seeding is plain SQL, so a
later change to a model can't break the insert into a database built only up to the revision under test
"""

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import (
    _create_engine_for_database,
    _drop_database,
    _recreate_database,
    _run_alembic,
    _run_alembic_upgrade,
)

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_users_import_rules_mode"
_BEFORE_REVISION = "c7b2e5a9d134"
_MODE_REVISION = "e4b9d1a7c352"
_USER_ID = UUID("11111111-1111-4111-8111-111111111111")

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user_id, 'mode@example.com', 'Mode', 'America/Toronto', 'CAD')",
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


async def test_the_migration_starts_every_user_on_automatic_and_its_rollback_upgrades_again():
    """An existing user is on automatic, the database refuses another value, and a rollback drops the choice and upgrades again"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
        await _run(*_SEED)

        _run_alembic_upgrade(_DATABASE_NAME, revision=_MODE_REVISION)

        assert await _run("SELECT import_rules_mode FROM users") == [("automatic",)], (
            "a user from before the choice applies rules automatically"
        )
        with pytest.raises(IntegrityError, match="ck_users_import_rules_mode"):
            await _run("UPDATE users SET import_rules_mode = 'sometimes'")
        await _run("UPDATE users SET import_rules_mode = 'skip_review'")

        rolled_back = _run_alembic(_DATABASE_NAME, "downgrade", _BEFORE_REVISION)

        assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
        columns = await _run("SELECT column_name FROM information_schema.columns WHERE table_name = 'users'")
        assert ("import_rules_mode",) not in columns

        _run_alembic_upgrade(_DATABASE_NAME, revision=_MODE_REVISION)
        assert await _run("SELECT import_rules_mode FROM users") == [("automatic",)]
    finally:
        await _drop_database(_DATABASE_NAME)
