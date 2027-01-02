"""The migration that leaves read and write as the only access an owner can give

These tests catch the upgrade losing or widening access somebody was given, and leaving the admin level
behind. Seeding is plain SQL, so a later change to a model can't break the insert into a database built
only up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_only_read_or_write_access"
_REVISION = "e7b4d2c90a16"
_PREVIOUS_REVISION = "a3e8c5d17f42"

_IDS = {
    "owner": "11111111-1111-4111-8111-111111111111",
    "reader": "11111111-1111-4111-8111-222222222222",
    "writer": "11111111-1111-4111-8111-333333333333",
    "manager": "11111111-1111-4111-8111-444444444444",
    "family": "22222222-2222-4222-8222-222222222222",
    "joint": "33333333-3333-4333-8333-333333333333",
    "food": "44444444-4444-4444-8444-444444444444",
}

_ACCOUNT_GRANT = "INSERT INTO account_permissions (id, group_id, owner_id, account_id, user_id, level) VALUES"
_BUDGET_GRANT = "INSERT INTO budget_permissions (id, group_id, owner_id, base_budget_id, user_id, level) VALUES"

# The owner shares one account and one budget with three people, each at a level of their own
_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES"
    " (:owner, 'owner@example.com', 'Owner', 'UTC', 'CAD'),"
    " (:reader, 'reader@example.com', 'Reader', 'UTC', 'CAD'),"
    " (:writer, 'writer@example.com', 'Writer', 'UTC', 'CAD'),"
    " (:manager, 'manager@example.com', 'Manager', 'UTC', 'CAD')",
    "INSERT INTO groups (id, owner_id, name) VALUES (:family, :owner, 'Family')",
    "INSERT INTO group_members (group_id, user_id, is_admin) VALUES"
    " (:family, :owner, true), (:family, :reader, false), (:family, :writer, false), (:family, :manager, false)",
    "INSERT INTO accounts (id, owner_id, name, currency, account_kind, account_type, is_archived)"
    " VALUES (:joint, :owner, 'Joint', 'CAD', 'ASSET', 'CHECKING', false)",
    "INSERT INTO base_budgets (id, owner_id, name, currency, recurrence_freq, instance_length, recurs)"
    " VALUES (:food, :owner, 'Food', 'CAD', 'MONTHLY', 1, true)",
    f"{_ACCOUNT_GRANT} (gen_random_uuid(), :family, :owner, :joint, :reader, 'READ')",
    f"{_ACCOUNT_GRANT} (gen_random_uuid(), :family, :owner, :joint, :writer, 'WRITE')",
    f"{_ACCOUNT_GRANT} (gen_random_uuid(), :family, :owner, :joint, :manager, 'ADMIN')",
    f"{_BUDGET_GRANT} (gen_random_uuid(), :family, :owner, :food, :reader, 'READ')",
    f"{_BUDGET_GRANT} (gen_random_uuid(), :family, :owner, :food, :writer, 'WRITE')",
    f"{_BUDGET_GRANT} (gen_random_uuid(), :family, :owner, :food, :manager, 'ADMIN')",
)

_ACCOUNT_LEVELS = "SELECT user_id::text, level::text FROM account_permissions ORDER BY user_id"
_BUDGET_LEVELS = "SELECT user_id::text, level::text FROM budget_permissions ORDER BY user_id"
_LABELS = "SELECT unnest(enum_range(NULL::permissionlevel))::text"
_WITHOUT_ADMIN = [(_IDS["reader"], "READ"), (_IDS["writer"], "WRITE"), (_IDS["manager"], "WRITE")]


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding access at every level, and dropped afterwards"""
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
                named = {name: value for name, value in _IDS.items() if f":{name}" in statement}
                result = await connection.execute(text(statement), named)
            return [tuple(row) for row in result] if result is not None and result.returns_rows else []
    finally:
        await engine.dispose()


async def test_admin_access_becomes_write_access_and_nobody_elses_changes(database):
    """Each person keeps what they were given, with admin now write, through an upgrade, a rollback and a second upgrade"""
    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(_ACCOUNT_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_BUDGET_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_LABELS) == [("READ",), ("WRITE",)]

    rolled_back = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run(_ACCOUNT_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_BUDGET_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_LABELS) == [("READ",), ("WRITE",), ("ADMIN",)]

    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(_ACCOUNT_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_BUDGET_LEVELS) == _WITHOUT_ADMIN
    assert await _run(_LABELS) == [("READ",), ("WRITE",)]


async def test_the_helpers_for_the_admin_level_are_dropped(database):
    """A database from before the upgrade holds both functions, and neither is left answering for a level that is gone"""
    await _run(
        "CREATE FUNCTION public.manageable_account_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT '{}'::uuid[] $$",
        "CREATE FUNCTION public.manageable_base_budget_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT '{}'::uuid[] $$",
    )

    _run_alembic_upgrade(database, revision=_REVISION)

    assert await _run("SELECT proname FROM pg_proc WHERE proname LIKE 'manageable%'") == []
