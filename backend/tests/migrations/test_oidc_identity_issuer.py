"""The migration that records on each linked sign-in the issuer it was made under

These tests catch the upgrade giving a link another provider's issuer or a constant, a rollback that keeps a link
made under an issuer its provider no longer has, a rollback that restores the old unique pair before removing such a
link, and a rollback that can't be upgraded again. Seeding is plain SQL, so a later change to a model can't break the
insert into a database built only up to the revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_oidc_identity_issuer"
_BEFORE_REVISION = "672ef138e42f"
_ISSUER_REVISION = "c5e1a7d3f9b2"

# Two providers, 5555… and 6666…, each with a link to the same subject
_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) VALUES "
    "('11111111-1111-4111-8111-111111111111', 'first@example.com', 'First', 'America/Toronto', 'CAD'), "
    "('22222222-2222-4222-8222-222222222222', 'second@example.com', 'Second', 'America/Toronto', 'CAD')",
    "INSERT INTO oidc_providers (id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) VALUES "
    "('55555555-5555-4555-8555-555555555555', 'first', 'First', 'https://first.example.test', 'client', 'sealed', 'openid email', true), "
    "('66666666-6666-4666-8666-666666666666', 'second', 'Second', 'https://second.example.test', 'client', 'sealed', 'openid email', true)",
    "INSERT INTO oidc_identities (id, user_id, provider_id, subject, email) VALUES "
    "('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555', "
    "'alex', 'first@example.com'), "
    "('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', '66666666-6666-4666-8666-666666666666', "
    "'alex', 'second@example.com')",
)
_ISSUERS = "SELECT id::text, issuer FROM oidc_identities ORDER BY id"
_ISSUER_COLUMN = "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'oidc_identities' AND column_name = 'issuer'"

# After the first provider moves to a new issuer, the same subject is linked again under it, as a person relinking
# from Settings leaves it: one link under the old issuer and one under the current one
_MOVE_AND_RELINK = (
    "UPDATE oidc_providers SET issuer = 'https://moved.example.test' WHERE id = '55555555-5555-4555-8555-555555555555'",
    "INSERT INTO oidc_identities (id, user_id, provider_id, issuer, subject, email) VALUES "
    "('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555', "
    "'https://moved.example.test', 'alex', 'first@example.com')",
)


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding two providers with a link each to the same subject"""
    await _recreate_database(_DATABASE_NAME)
    try:
        _run_alembic_upgrade(_DATABASE_NAME, revision=_BEFORE_REVISION)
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


async def test_upgrade_gives_each_link_its_own_providers_issuer(database):
    """Each link gets the issuer of the provider it belongs to, and the issuer is required from then on"""
    _run_alembic_upgrade(database, revision=_ISSUER_REVISION)

    assert await _run(_ISSUERS) == [
        ("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "https://first.example.test"),
        ("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "https://second.example.test"),
    ]
    assert await _run(_ISSUER_COLUMN) == [("NO",)]


async def test_downgrade_removes_only_links_under_an_issuer_their_provider_no_longer_has(database):
    """The rollback deletes the link under the old issuer, keeps the rest, and the issuer comes back on upgrade"""
    _run_alembic_upgrade(database, revision=_ISSUER_REVISION)
    await _run(*_MOVE_AND_RELINK)

    rolled_back = _run_alembic(database, "downgrade", _BEFORE_REVISION)

    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run(_ISSUER_COLUMN) == []
    assert await _run("SELECT id::text FROM oidc_identities ORDER BY id") == [
        ("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",),
        ("cccccccc-cccc-4ccc-8ccc-cccccccccccc",),
    ], "only the link under the first provider's old issuer is gone"

    _run_alembic_upgrade(database, revision=_ISSUER_REVISION)

    assert await _run(_ISSUERS) == [
        ("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "https://second.example.test"),
        ("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "https://moved.example.test"),
    ]
