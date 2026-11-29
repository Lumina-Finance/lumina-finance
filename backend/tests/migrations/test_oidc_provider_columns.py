"""The migration that adds the columns a provider sign-up stores and lets a provider row hold no secret

These tests catch the migration changing a provider, identity or roundtrip that existed before it, a rollback that
destroys a provider row with no stored secret instead of stopping, and a rollback that can't be upgraded again.
Seeding is plain SQL, so a later change to a model can't break the insert into a database built only up to the
revision before the one under test
"""

import pytest
from sqlalchemy import text

from tests.conftest import WORKER_DB_NAME
from tests.migrations.support import _create_engine_for_database, _drop_database, _recreate_database, _run_alembic, _run_alembic_upgrade

_DATABASE_NAME = f"{WORKER_DB_NAME}_alembic_oidc_provider_columns"
_BEFORE_REVISION = "a8e3c5b1d476"
_COLUMNS_REVISION = "672ef138e42f"

_SEED = (
    "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING",
    "INSERT INTO users (id, email, first_name, tz, base_currency) "
    "VALUES ('11111111-1111-4111-8111-111111111111', 'linked@example.com', 'Linked', 'America/Toronto', 'CAD')",
    "INSERT INTO oidc_providers (id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) VALUES "
    "('55555555-5555-4555-8555-555555555555', 'example', 'Example', 'https://id.example.test', 'client', 'sealed', 'openid email', true)",
    "INSERT INTO oidc_identities (id, user_id, provider_id, subject, email) VALUES "
    "(gen_random_uuid(), '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555', 'subject-1', 'linked@example.com')",
    "INSERT INTO oidc_authorization_requests (id, state_hash, nonce, code_verifier, provider_id, expires_at) VALUES "
    "(gen_random_uuid(), 'state', 'nonce', 'verifier', '55555555-5555-4555-8555-555555555555', now() + interval '10 minutes')",
)
_NEW_COLUMNS = (
    "SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE "
    "(table_name = 'oidc_authorization_requests' AND column_name IN ('first_name', 'last_name', 'signup_token')) "
    "OR (table_name = 'oidc_identities' AND column_name = 'organisation_id') ORDER BY table_name, column_name"
)
_SECRET_NULLABLE = (
    "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'oidc_providers' AND column_name = 'client_secret_encrypted'"
)
_PROVIDER_WITHOUT_SECRET = (
    "INSERT INTO oidc_providers (id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) VALUES "
    "(gen_random_uuid(), 'generated', 'Generated', 'https://other.example.test', 'client', NULL, 'openid email', true)"
)


@pytest.fixture
async def database():
    """A database of its own at the revision before, holding a provider with a linked identity and a pending roundtrip"""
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


async def test_upgrade_adds_the_columns_empty_and_keeps_what_existed(database):
    """A provider keeps its secret, and an identity and a pending roundtrip stay with the new columns empty"""
    _run_alembic_upgrade(database, revision=_COLUMNS_REVISION)

    assert await _run(_NEW_COLUMNS) == [
        ("oidc_authorization_requests", "first_name", "YES"),
        ("oidc_authorization_requests", "last_name", "YES"),
        ("oidc_authorization_requests", "signup_token", "YES"),
        ("oidc_identities", "organisation_id", "YES"),
    ]
    assert await _run("SELECT client_secret_encrypted FROM oidc_providers") == [("sealed",)], "the stored secret is kept"
    assert await _run("SELECT organisation_id FROM oidc_identities") == [(None,)]
    assert await _run("SELECT first_name, last_name, signup_token FROM oidc_authorization_requests") == [(None, None, None)]
    assert await _run(_SECRET_NULLABLE) == [("YES",)]
    await _run(_PROVIDER_WITHOUT_SECRET)
    assert await _run("SELECT count(*) FROM oidc_providers WHERE client_secret_encrypted IS NULL") == [(1,)], "a provider can hold no secret"


async def test_downgrade_stops_while_a_provider_has_no_stored_secret_and_keeps_every_row(database):
    """A rollback that would have to invent a secret refuses, and leaves the provider and its identity as they are"""
    _run_alembic_upgrade(database, revision=_COLUMNS_REVISION)
    await _run(_PROVIDER_WITHOUT_SECRET)

    refused = _run_alembic(database, "downgrade", _BEFORE_REVISION)

    assert refused.returncode != 0
    assert "have no stored secret" in refused.stdout + refused.stderr
    assert await _run("SELECT count(*) FROM oidc_providers") == [(2,)], "no provider row was deleted"
    assert await _run("SELECT count(*) FROM oidc_identities") == [(1,)], "no linked identity was deleted"
    assert await _run(_SECRET_NULLABLE) == [("YES",)], "the failed rollback left the schema as it was"


async def test_downgrade_drops_the_columns_and_upgrades_back(database):
    """With every provider holding a secret the rollback drops the columns, requires a secret again and upgrades again"""
    _run_alembic_upgrade(database, revision=_COLUMNS_REVISION)

    rolled_back = _run_alembic(database, "downgrade", _BEFORE_REVISION)

    assert rolled_back.returncode == 0, rolled_back.stdout + rolled_back.stderr
    assert await _run(_NEW_COLUMNS) == []
    assert await _run(_SECRET_NULLABLE) == [("NO",)]
    assert await _run("SELECT client_secret_encrypted FROM oidc_providers") == [("sealed",)]
    assert await _run("SELECT count(*) FROM oidc_identities") == [(1,)]
    assert await _run("SELECT count(*) FROM oidc_authorization_requests") == [(1,)]

    _run_alembic_upgrade(database, revision=_COLUMNS_REVISION)

    assert len(await _run(_NEW_COLUMNS)) == 4
    assert await _run(_SECRET_NULLABLE) == [("YES",)]
