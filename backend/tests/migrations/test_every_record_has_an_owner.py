"""The migration that gives each account and budget a group owned to that group's owner

These tests catch the upgrade losing a record or its history, leaving one without an owner, and giving
or keeping access nobody had. Seeding is plain SQL, so a later change to a model can't break the insert
into a database built only up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_every_record_has_an_owner"
_REVISION = "a3e8c5d17f42"
_PREVIOUS_REVISION = "8d1b6e3f9a24"

_IDS = {
    "owner": "11111111-1111-4111-8111-111111111111",
    "admin": "11111111-1111-4111-8111-222222222222",
    "member": "11111111-1111-4111-8111-333333333333",
    "family": "22222222-2222-4222-8222-111111111111",
    "friends": "22222222-2222-4222-8222-222222222222",
    "joint": "33333333-3333-4333-8333-111111111111",
    "own": "33333333-3333-4333-8333-222222222222",
    "club": "33333333-3333-4333-8333-333333333333",
    "food": "44444444-4444-4444-8444-111111111111",
    "fun": "44444444-4444-4444-8444-222222222222",
    "category": "55555555-5555-4555-8555-555555555555",
    "transaction": "66666666-6666-4666-8666-666666666666",
}

_ACCOUNT = (
    "INSERT INTO accounts (id, owner_id, group_id, name, currency, account_kind, account_type, is_archived)"
    " VALUES ({}, 'CAD', 'ASSET', 'CHECKING', false)"
)
_BUDGET = (
    "INSERT INTO base_budgets (id, owner_id, group_id, name, currency, recurrence_freq, instance_length, recurs)"
    " VALUES ({}, 'CAD', 'MONTHLY', 1, true)"
)
_ACCOUNT_GRANT = "INSERT INTO account_permissions (id, group_id, user_id, account_id, level) VALUES (gen_random_uuid(), {})"
_BUDGET_GRANT = "INSERT INTO budget_permissions (id, group_id, user_id, base_budget_id, level) VALUES (gen_random_uuid(), {})"

# The family's owner isn't among its members, and the friends' owner is a plain one, as rows added
# straight to the database could be
_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES"
    " (:owner, 'owner@example.com', 'Owner', 'UTC', 'CAD'),"
    " (:admin, 'admin@example.com', 'Admin', 'UTC', 'CAD'),"
    " (:member, 'member@example.com', 'Member', 'UTC', 'CAD')",
    "INSERT INTO groups (id, owner_id, name) VALUES (:family, :owner, 'Family'), (:friends, :owner, 'Friends')",
    "INSERT INTO group_members (group_id, user_id, is_admin) VALUES"
    " (:family, :admin, true), (:family, :member, false), (:friends, :owner, false), (:friends, :member, false)",
    _ACCOUNT.format(":joint, NULL, :family, 'Joint'"),
    _ACCOUNT.format(":club, NULL, :friends, 'Club'"),
    _ACCOUNT.format(":own, :owner, NULL, 'Own'"),
    _BUDGET.format(":food, NULL, :family, 'Food'"),
    _BUDGET.format(":fun, :owner, NULL, 'Fun'"),
    "INSERT INTO categories (id, name, kind, group_id) VALUES (:category, 'Groceries', 'EXPENSE', :family)",
    "INSERT INTO transactions (id, created_by_user_id, account_id, dt, category_id, amount, currency)"
    " VALUES (:transaction, :member, :joint, '2026-03-15', :category, -12000, 'CAD')",
    "INSERT INTO account_balance_snapshots (account_id, dt, balance) VALUES (:joint, '2026-03-15', -12000)",
    "INSERT INTO budgets (id, base_budget_id, period_start, period_end, overall_limit)"
    " VALUES (gen_random_uuid(), :food, '2026-03-01', '2026-03-31', 50000)",
    "INSERT INTO budget_tracked_categories (id, base_budget_id, category_id, added_at)"
    " VALUES (gen_random_uuid(), :food, :category, '2026-01-01')",
    # The one grant that stays, then one to an account's new owner, one through a group that didn't own the
    # account, one on an account a person owned, and one on each budget
    _ACCOUNT_GRANT.format(":family, :member, :joint, 'WRITE'"),
    _ACCOUNT_GRANT.format(":friends, :owner, :club, 'READ'"),
    _ACCOUNT_GRANT.format(":friends, :member, :joint, 'ADMIN'"),
    _ACCOUNT_GRANT.format(":friends, :member, :own, 'READ'"),
    _BUDGET_GRANT.format(":family, :member, :food, 'READ'"),
    _BUDGET_GRANT.format(":friends, :member, :fun, 'READ'"),
)

# What the migration must leave as it was, a figure from each table of a record's history
_HISTORY = (
    "SELECT t.amount, t.category_id::text, t.created_by_user_id::text, s.balance, b.overall_limit, tracked.category_id::text"
    " FROM transactions t"
    " JOIN account_balance_snapshots s ON s.account_id = t.account_id"
    " JOIN budgets b ON b.base_budget_id = :food"
    " JOIN budget_tracked_categories tracked ON tracked.base_budget_id = :food"
    " WHERE t.account_id = :joint"
)
_OWNERS = "SELECT name, owner_id::text FROM accounts UNION ALL SELECT name, owner_id::text FROM base_budgets ORDER BY name"
_ACCOUNT_GRANTS = "SELECT group_id::text, user_id::text, account_id::text, level::text FROM account_permissions"
_EVERYONE_OWNED = [(name, _IDS["owner"]) for name in ("Club", "Food", "Fun", "Joint", "Own")]


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding a group's records, and dropped afterwards"""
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


async def test_a_groups_records_become_its_owners_and_keep_their_history(database):
    """Every record ends with a person, through an upgrade, a rollback and a second upgrade, with its history untouched"""
    history = await _run(_HISTORY)
    assert len(history) == 1, "the group's account and budget start with history to keep"

    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(_OWNERS) == _EVERYONE_OWNED
    assert await _run(_HISTORY) == history

    rolled_back = _run_alembic(database, "downgrade", _PREVIOUS_REVISION)
    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run(_OWNERS) == _EVERYONE_OWNED, "nothing goes back to a group, since nothing says which ones did"
    assert (
        await _run("SELECT name FROM accounts WHERE group_id IS NOT NULL UNION ALL SELECT name FROM base_budgets WHERE group_id IS NOT NULL")
        == []
    )
    assert await _run(_HISTORY) == history

    _run_alembic_upgrade(database, revision=_REVISION)
    assert await _run(_OWNERS) == _EVERYONE_OWNED
    assert await _run(_HISTORY) == history
    assert await _run(_ACCOUNT_GRANTS) == [], "the rollback leaves no group on a record to say which access was given through the right one"


async def test_only_access_a_group_gave_on_its_own_account_is_kept(database):
    """The member keeps the access they had to the group's account, in its owner's name, and nobody gains any"""
    _run_alembic_upgrade(database, revision=_REVISION)

    kept = (_IDS["family"], _IDS["member"], _IDS["joint"], "WRITE")
    assert await _run(_ACCOUNT_GRANTS) == [kept]
    assert await _run("SELECT owner_id::text FROM account_permissions") == [(_IDS["owner"],)]
    assert await _run("SELECT id FROM budget_permissions") == [], "a budget now counts all of its owner's accounts"


async def test_each_group_owner_becomes_an_admin_member_so_what_they_share_can_name_them(database):
    """An owner missing from their group joins it, one who was a plain member is made an admin, and nobody else changes"""
    _run_alembic_upgrade(database, revision=_REVISION)

    members = await _run("SELECT group_id::text, user_id::text, is_admin FROM group_members")

    assert set(members) == {
        (_IDS["family"], _IDS["owner"], True),
        (_IDS["family"], _IDS["admin"], True),
        (_IDS["family"], _IDS["member"], False),
        (_IDS["friends"], _IDS["owner"], True),
        (_IDS["friends"], _IDS["member"], False),
    }


async def test_access_ends_with_the_membership_of_either_person(database):
    """Once upgraded, access kept on a group's account ends when the owner it now names leaves the group"""
    _run_alembic_upgrade(database, revision=_REVISION)

    await _run("DELETE FROM group_members WHERE group_id = :family AND user_id = :owner")

    assert await _run(_ACCOUNT_GRANTS) == []
    assert await _run(_OWNERS) == _EVERYONE_OWNED, "the account itself stays its owner's"
