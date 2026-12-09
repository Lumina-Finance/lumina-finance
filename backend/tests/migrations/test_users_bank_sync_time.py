"""The migration that adds the daily bank sync time

A user from before it starts on 6:00 PM. These tests catch the migration starting anyone on another
time, the database taking a time the settings page doesn't offer, and a rollback that can't be
upgraded again. Seeding is plain SQL, so a later change to a model can't break the insert into a
database built only up to the revision under test
"""

from datetime import time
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

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_users_bank_sync_time"
_BEFORE_REVISION = "c3a8e5d1f7b2"
_SYNC_TIME_REVISION = "b5e2d8a4c1f7"
_USER_ID = UUID("22222222-2222-4222-8222-222222222222")

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user_id, 'sync@example.com', 'Sync', 'America/Toronto', 'CAD')",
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


async def test_the_migration_starts_every_user_at_6_pm_and_its_rollback_upgrades_again():
    """An existing user is at 6:00 PM, the database refuses a quarter hour, and a rollback drops the time and upgrades again"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
        await _run(*_SEED)

        _run_alembic_upgrade(_DATABASE_NAME, revision=_SYNC_TIME_REVISION)
        assert await _run("SELECT bank_sync_time FROM users") == [(time(18, 0),)], "an existing user started on another time"
        with pytest.raises(IntegrityError, match="ck_users_bank_sync_time"):
            await _run("UPDATE users SET bank_sync_time = '18:15'")
        with pytest.raises(IntegrityError, match="ck_users_bank_sync_time"):
            await _run("UPDATE users SET bank_sync_time = '18:30:05'")
        await _run("UPDATE users SET bank_sync_time = '07:30'")

        rolled_back = _run_alembic(_DATABASE_NAME, "downgrade", _BEFORE_REVISION)

        assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
        columns = await _run("SELECT column_name FROM information_schema.columns WHERE table_name = 'users'")
        assert ("bank_sync_time",) not in columns

        _run_alembic_upgrade(_DATABASE_NAME, revision=_SYNC_TIME_REVISION)
        assert await _run("SELECT bank_sync_time FROM users") == [(time(18, 0),)]
    finally:
        await _drop_database(_DATABASE_NAME)
