"""The migration that lets a transaction hold parts starts every existing transaction unsplit

These tests catch the upgrade splitting or dropping an existing transaction, and a rollback that would
lose parts and count each split amount twice. Seeding is plain SQL, so a later change to a model can't
break the insert into a database built only up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_split_transactions"
_REVISION = "c3d8f1a6e297"
_PREVIOUS_REVISION = "c3a8e5d1f7b2"

_IDS = {
    "user": "11111111-1111-4111-8111-111111111111",
    "account": "22222222-2222-4222-8222-222222222222",
    "category": "33333333-3333-4333-8333-333333333333",
    "merchant": "44444444-4444-4444-8444-444444444444",
    "transaction": "55555555-5555-4555-8555-555555555555",
}

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES (:user, 'split@example.com', 'Split', 'UTC', 'CAD')",
    "INSERT INTO accounts (id, owner_id, name, currency, account_kind, account_type, is_archived)"
    " VALUES (:account, :user, 'Everyday', 'CAD', 'ASSET', 'CHECKING', false)",
    "INSERT INTO categories (id, name, kind, is_system) VALUES (:category, 'Split category', 'EXPENSE', true)",
    "INSERT INTO merchants (id, name, is_system) VALUES (:merchant, 'Split merchant', true)",
    "INSERT INTO transactions (id, created_by_user_id, account_id, dt, merchant_id, category_id, amount, currency)"
    " VALUES (:transaction, :user, :account, '2026-03-15', :merchant, :category, -12000, 'CAD')",
)

_PART = (
    "INSERT INTO transactions"
    " (id, created_by_user_id, account_id, dt, merchant_id, category_id, amount, currency, split_parent_id, split_position)"
    " VALUES (gen_random_uuid(), :user, :account, '2026-03-15', :merchant, :category, :amount, 'CAD', :transaction, :position)"
)


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding one transaction, and dropped afterwards"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_PREVIOUS_REVISION)
        await _run(*_SEED)
        yield _DATABASE_NAME
    finally:
        await _drop_database(_DATABASE_NAME)


async def _run(*statements: str, **parameters) -> list[tuple]:
    """Run statements against the database under test in one transaction and return the rows of the last"""
    engine = _create_engine_for_database(_DATABASE_NAME)
    try:
        async with engine.begin() as connection:
            result = None
            for statement in statements:
                result = await connection.execute(text(statement), {**_IDS, **parameters})
            return [tuple(row) for row in result] if result is not None and result.returns_rows else []
    finally:
        await engine.dispose()


async def test_upgrade_leaves_transactions_unsplit_and_rolls_back_only_without_parts(database):
    """The transaction from before is unsplit, a rollback is refused while parts exist, and goes through once they're gone"""
    _run_alembic_upgrade(database, revision=_REVISION)
    transactions = "SELECT id::text, is_split, split_parent_id FROM transactions"
    assert await _run(transactions) == [(_IDS["transaction"], False, None)]

    await _run("UPDATE transactions SET is_split = true WHERE id = :transaction")
    await _run(_PART, amount=-8000, position=0)
    await _run(_PART, amount=-4000, position=1)
    refused = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert refused.returncode != 0, "a rollback while parts exist would count each split amount twice"
    assert "Transactions still have parts" in refused.stdout + refused.stderr, "the rollback stopped for the parts and not for another reason"
    assert len(await _run("SELECT id FROM transactions")) == 3

    await _run("DELETE FROM transactions WHERE split_parent_id IS NOT NULL", "UPDATE transactions SET is_split = false WHERE id = :transaction")
    rolled_back = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run("SELECT id::text FROM transactions") == [(_IDS["transaction"],)]

    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(transactions) == [(_IDS["transaction"], False, None)]
