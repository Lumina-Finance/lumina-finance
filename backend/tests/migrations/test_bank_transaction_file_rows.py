"""The migration that lets a bank transaction be a row of an imported file waiting for review

Bank items already stored must come through unchanged. These tests catch a file row holding a bank
identity or a bank item missing one, a bank ID held twice in an account among waiting file rows, a
cleaned-up import run taking its waiting rows with it, a policy that doesn't see the run a row names, and
a rollback that keeps file rows or can't be upgraded again. Seeding is plain SQL, so a later change to a
model can't break the insert into a database built only up to the revision under test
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

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_bank_transaction_file_rows"
_BEFORE_REVISION = "e4b9d1a7c352"
_FILE_ROWS_REVISION = "f2c6a8d3e714"
_IDS = {
    "user_id": UUID("11111111-1111-4111-8111-111111111111"),
    "account_id": UUID("22222222-2222-4222-8222-222222222222"),
    "other_account_id": UUID("33333333-3333-4333-8333-333333333333"),
    "run_id": UUID("44444444-4444-4444-8444-444444444444"),
}

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user_id, 'file@example.com', 'File', 'America/Toronto', 'CAD')",
    "INSERT INTO accounts (id, owner_id, account_kind, account_type, name, currency, is_archived) "
    "VALUES (:account_id, :user_id, 'ASSET', 'CHECKING', 'Everyday', 'CAD', false), "
    "(:other_account_id, :user_id, 'ASSET', 'CHECKING', 'Savings', 'CAD', false)",
    "INSERT INTO import_runs (id, owner_id, source, expected_transaction_count, account_mappings, category_mappings) "
    "VALUES (:run_id, :user_id, 'generic', 2, '{}', '{}')",
    "INSERT INTO bank_transactions (id, owner_id, account_id, provider, external_account_id, external_transaction_hash, disposition, "
    "observed_date, observed_amount, description, observed_at) VALUES "
    "(gen_random_uuid(), :user_id, :account_id, 'simplefin', 'ACT-1', repeat('1', 64), 'awaiting_review', "
    "'2026-11-02', -1250, 'MARKET', now())",
)

_FILE_ROW = (
    "INSERT INTO bank_transactions (id, owner_id, account_id, source, {columns}disposition, observed_date, observed_amount, description, "
    "observed_at, file_values) VALUES (gen_random_uuid(), :user_id, {account}, 'file', {values}'awaiting_review', '2026-11-03', -900, "
    "'CAFE', now(), '{{\"kind\": \"csv\"}}')"
)


def _file_row(*, account: str = ":account_id", extra: dict[str, str] | None = None) -> str:
    """Return the statement inserting a waiting file row, with the given extra columns and their values"""
    extra = extra or {}
    columns = "".join(f"{column}, " for column in extra)
    values = "".join(f"{value}, " for value in extra.values())
    return _FILE_ROW.format(columns=columns, values=values, account=account)


async def _read(statement: str) -> list[tuple]:
    """Return the rows a query reads from the generated database"""
    engine = _create_engine_for_database(_DATABASE_NAME)
    try:
        async with engine.connect() as connection:
            return [tuple(row) for row in await connection.execute(text(statement), _IDS)]
    finally:
        await engine.dispose()


async def _execute(*statements: str) -> None:
    """Run statements against the generated database in one transaction"""
    engine = _create_engine_for_database(_DATABASE_NAME)
    try:
        async with engine.begin() as connection:
            for statement in statements:
                await connection.execute(text(statement), _IDS)
    finally:
        await engine.dispose()


async def _write_check() -> str:
    """Return the write rule of the bank transactions policy"""
    ((rule,),) = await _read("SELECT with_check FROM pg_policies WHERE tablename = 'bank_transactions'")
    return rule


async def test_the_migration_keeps_bank_items_holds_file_rows_apart_and_rolls_back_deleting_only_them():
    """A bank item is untouched, a file row holds no bank identity, and a rollback deletes the file rows alone and upgrades again"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
        await _execute(*_SEED)
        assert "import_run_id" not in await _write_check()

        _run_alembic_upgrade(_DATABASE_NAME, revision=_FILE_ROWS_REVISION)

        assert await _read("SELECT source, file_values, import_run_id FROM bank_transactions") == [("bank", None, None)]
        assert "import_run_id" in await _write_check(), "the policy sees the run a row names"

        await _execute(_file_row(extra={"import_run_id": ":run_id", "bank_transaction_hash": "repeat('a', 64)"}))
        refused = [
            _file_row(extra={"provider": "'simplefin'"}),
            _file_row().replace("'awaiting_review'", "'dismissed'"),
            "UPDATE bank_transactions SET external_transaction_hash = NULL WHERE source = 'bank'",
            "UPDATE bank_transactions SET file_values = '{}' WHERE source = 'bank'",
            "UPDATE bank_transactions SET file_values = NULL WHERE source = 'file'",
            _file_row(extra={"bank_transaction_hash": "repeat('a', 64)"}),
        ]
        for statement in refused:
            with pytest.raises(IntegrityError):
                await _execute(statement)

        await _execute(_file_row(account=":other_account_id", extra={"bank_transaction_hash": "repeat('a', 64)"}))
        await _execute("DELETE FROM import_runs")
        assert await _read("SELECT count(*), count(import_run_id) FROM bank_transactions WHERE source = 'file'") == [(2, 0)], (
            "a run cleaned up keeps the rows still waiting"
        )

        rolled_back = _run_alembic(_DATABASE_NAME, "downgrade", _BEFORE_REVISION)

        assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
        assert await _read("SELECT description, provider FROM bank_transactions") == [("MARKET", "simplefin")]
        assert "import_run_id" not in await _write_check()
        columns = {name for (name,) in await _read("SELECT column_name FROM information_schema.columns WHERE table_name = 'bank_transactions'")}
        assert {"source", "import_run_id", "bank_transaction_hash", "file_values"}.isdisjoint(columns)

        _run_alembic_upgrade(_DATABASE_NAME, revision=_FILE_ROWS_REVISION)
        assert await _read("SELECT source FROM bank_transactions") == [("bank",)]
    finally:
        await _drop_database(_DATABASE_NAME)
