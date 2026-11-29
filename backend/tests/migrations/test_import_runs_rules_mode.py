"""The migration that records, on an import run, the choice of when import rules applied when it was opened

A run from before it carries no choice and saves as it always did. These tests catch the migration
giving an old run a choice, the database taking a value the app doesn't offer, and a rollback that
can't be upgraded again. Seeding is plain SQL, so a later change to a model can't break the insert
into a database built only up to the revision under test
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

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_import_runs_rules_mode"
_BEFORE_REVISION = "f2c6a8d3e714"
_MODE_REVISION = "a8e3c5b1d476"
_USER_ID = UUID("11111111-1111-4111-8111-111111111111")

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user_id, 'run@example.com', 'Run', 'America/Toronto', 'CAD')",
    "INSERT INTO import_runs (id, owner_id, source, expected_transaction_count, account_mappings, category_mappings) "
    "VALUES (gen_random_uuid(), :user_id, 'generic', 1, '{}', '{}')",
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


async def test_the_migration_leaves_old_runs_without_a_choice_and_its_rollback_upgrades_again():
    """A run from before the choice holds none, the database refuses another value, and a rollback drops the column and upgrades again"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
        await _run(*_SEED)

        _run_alembic_upgrade(_DATABASE_NAME, revision=_MODE_REVISION)

        assert await _run("SELECT rules_mode FROM import_runs") == [(None,)], "a run from before the choice carries none"
        await _run("UPDATE import_runs SET rules_mode = 'manual'")
        with pytest.raises(IntegrityError, match="ck_import_runs_rules_mode"):
            await _run("UPDATE import_runs SET rules_mode = 'sometimes'")

        rolled_back = _run_alembic(_DATABASE_NAME, "downgrade", _BEFORE_REVISION)

        assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
        columns = {name for (name,) in await _run("SELECT column_name FROM information_schema.columns WHERE table_name = 'import_runs'")}
        assert "rules_mode" not in columns

        _run_alembic_upgrade(_DATABASE_NAME, revision=_MODE_REVISION)
        assert await _run("SELECT rules_mode FROM import_runs") == [(None,)]
    finally:
        await _drop_database(_DATABASE_NAME)
