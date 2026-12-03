"""Encryption key rotation tests"""

import re

import pytest
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import text

from app import encryption
from app.db.encryption_key import FINGERPRINT_TABLE, record_fingerprint
from app.db.key_fingerprint import read_fingerprint
from app.db.rls import grant_auth_table, grant_global_read_table
from app.encryption import generate_encryption_key, key_fingerprint
from app.models.auth import TotpCredential
from app.models.encryption_key import EncryptionKeyFingerprint
from scripts.rotate_app_encryption_key import RotationError, main, rotate_encryption_key
from tests.conftest import ScopedSession, engine

_TOTP_SECRET = "JBSWY3DPEHPK3PXP"
_OIDC_SECRET = "oidc-secret-1"
_SIGNUP_TOKEN = "a.signed.confirmation"
_PROVIDER_REFRESH_TOKEN = "provider-refresh-1"
_BANK_CREDENTIAL = "https://user:secret@bridge.example/simplefin"


@pytest.fixture
def key_file(tmp_path, monkeypatch):
    """Point the key file and its directory at a temporary path"""
    monkeypatch.setattr(encryption, "_SECRETS_DIR", tmp_path)
    monkeypatch.setattr(encryption, "KEY_FILE", tmp_path / "app_encryption_key")
    return encryption.KEY_FILE


@pytest.fixture
def current_key(key_file, monkeypatch):
    """Persist a key to the key file and clear the environment, returning that key

    The rotation resolves the key the app would, so the file standing alone is the default
    deployment: a key generated on first start with no environment variable set
    """
    key = generate_encryption_key()
    key_file.write_text(key)
    monkeypatch.delenv(encryption.KEY_ENV_VAR, raising=False)

    # The cached key outlives a single test, so clear it whenever the key moves
    encryption._app_key.cache_clear()
    yield key
    encryption._app_key.cache_clear()


async def _store_secrets(key: str) -> None:
    """Write one secret of each kind the app keeps, encrypted under a key"""
    fernet = Fernet(key.encode())
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO currencies (id, name, symbol, minor_unit_exponent) "
                "VALUES ('CAD', 'Canadian Dollar', '$', 2) ON CONFLICT (id) DO NOTHING"
            )
        )
        user_id = await connection.scalar(
            text(
                "INSERT INTO users (id, email, first_name, tz, base_currency) "
                "VALUES (gen_random_uuid(), 'rotation@example.com', 'Rotation', 'America/Toronto', 'CAD') "
                "RETURNING id"
            )
        )
        await connection.execute(
            text("INSERT INTO totp_credentials (user_id, secret_encrypted) VALUES (:user_id, :secret)"),
            {"user_id": user_id, "secret": fernet.encrypt(_TOTP_SECRET.encode()).decode()},
        )
        await connection.execute(
            text(
                "INSERT INTO auth_sessions (id, user_id, expires_at, provider_refresh_token, provider_checked_at) "
                "VALUES (gen_random_uuid(), :user_id, now() + interval '1 day', :token, now())"
            ),
            {"user_id": user_id, "token": fernet.encrypt(_PROVIDER_REFRESH_TOKEN.encode()).decode()},
        )
        await connection.execute(
            text(
                "INSERT INTO oidc_providers "
                "(id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) "
                "VALUES ('55555555-5555-4555-8555-555555555555', 'generic', 'OIDC', 'https://issuer.example', "
                "'client-1', :secret, 'openid email', true)"
            ),
            {"secret": fernet.encrypt(_OIDC_SECRET.encode()).decode()},
        )

        # A provider whose secret is made at each request stores none, and a roundtrip carries a sealed confirmation
        await connection.execute(
            text(
                "INSERT INTO oidc_providers "
                "(id, slug, display_name, issuer, client_id, client_secret_encrypted, scopes, enabled) "
                "VALUES (gen_random_uuid(), 'generated', 'Generated', 'https://generated.example', "
                "'client-2', NULL, 'openid email', true)"
            )
        )
        await connection.execute(
            text(
                "INSERT INTO oidc_authorization_requests "
                "(id, state_hash, nonce, code_verifier, provider_id, signup_token, expires_at) "
                "VALUES (gen_random_uuid(), 'a-state', 'a-nonce', 'a-verifier', '55555555-5555-4555-8555-555555555555', "
                ":token, now() + interval '10 minutes')"
            ),
            {"token": fernet.encrypt(_SIGNUP_TOKEN.encode()).decode()},
        )
        await connection.execute(
            text(
                "INSERT INTO bank_connections (id, owner_id, provider, provider_name, credential_encrypted, server_host) "
                "VALUES (gen_random_uuid(), :user_id, 'simplefin', 'SimpleFIN', :secret, 'bridge.example')"
            ),
            {"user_id": user_id, "secret": fernet.encrypt(_BANK_CREDENTIAL.encode()).decode()},
        )
        await connection.execute(
            text(
                "INSERT INTO bank_authorizations (id, owner_id, provider, credentials_encrypted, state_hash, expires_at) "
                "VALUES (gen_random_uuid(), :user_id, 'simplefin', :secret, 'a-state-hash', now() + interval '10 minutes')"
            ),
            {"user_id": user_id, "secret": fernet.encrypt(_BANK_CREDENTIAL.encode()).decode()},
        )


async def _read_stored(table: str, column: str) -> str:
    """Return a stored token from a column, leaving out a row that holds none"""
    async with engine.begin() as connection:
        return await connection.scalar(text(f"SELECT {column} FROM {table} WHERE {column} IS NOT NULL LIMIT 1"))  # noqa: S608


async def test_rotation_re_encrypts_every_labelled_column(current_key):
    """Every stored secret reads under the new key afterwards and none under the old one"""
    await _store_secrets(current_key)
    new_key = generate_encryption_key()

    rewritten = await rotate_encryption_key(engine, new_key)

    assert rewritten == {
        ("auth_sessions", "provider_refresh_token"): 1,
        ("bank_authorizations", "credentials_encrypted"): 1,
        ("bank_connections", "credential_encrypted"): 1,
        ("oidc_authorization_requests", "signup_token"): 1,
        ("oidc_providers", "client_secret_encrypted"): 1,
        ("totp_credentials", "secret_encrypted"): 1,
    }
    async with engine.begin() as connection:
        unstored = await connection.scalar(text("SELECT count(*) FROM oidc_providers WHERE client_secret_encrypted IS NULL"))
    assert unstored == 1, "a provider with no stored secret stays without one"
    for table, column, expected in (
        ("totp_credentials", "secret_encrypted", _TOTP_SECRET),
        ("auth_sessions", "provider_refresh_token", _PROVIDER_REFRESH_TOKEN),
        ("oidc_providers", "client_secret_encrypted", _OIDC_SECRET),
        ("oidc_authorization_requests", "signup_token", _SIGNUP_TOKEN),
        ("bank_connections", "credential_encrypted", _BANK_CREDENTIAL),
        ("bank_authorizations", "credentials_encrypted", _BANK_CREDENTIAL),
    ):
        stored = await _read_stored(table, column)
        assert Fernet(new_key.encode()).decrypt(stored.encode()).decode() == expected
        with pytest.raises(InvalidToken):
            Fernet(current_key.encode()).decrypt(stored.encode())


async def test_rotation_moves_the_recorded_fingerprint(current_key):
    """The record follows the data, so the app knows which key to expect afterwards"""
    await _store_secrets(current_key)
    new_key = generate_encryption_key()

    await rotate_encryption_key(engine, new_key)

    async with engine.begin() as connection:
        assert await read_fingerprint(connection, FINGERPRINT_TABLE) == key_fingerprint(new_key)


async def test_rotation_removes_the_stale_key_file(current_key, key_file):
    """The old key is cleared from the volume, leaving the environment as the only source"""
    await _store_secrets(current_key)

    await rotate_encryption_key(engine, generate_encryption_key())

    assert not key_file.exists()


async def test_a_failure_part_way_through_rewrites_nothing(current_key):
    """A column rewritten before the failure is rolled back with the rest

    Columns are rewritten in sorted order, so the OIDC secret is already re-encrypted
    inside the transaction by the time an unreadable TOTP row stops it. That is the case
    the single transaction exists for, and the earlier refusals cannot reach it because
    they all happen before the transaction opens
    """
    await _store_secrets(current_key)
    async with engine.begin() as connection:
        # A row the current key cannot read, which fails the rewrite rather than the checks
        await connection.execute(
            text(
                "INSERT INTO users (id, email, first_name, tz, base_currency) "
                "VALUES (gen_random_uuid(), 'corrupt@example.com', 'Corrupt', 'America/Toronto', 'CAD')"
            )
        )
        await connection.execute(
            text(
                "INSERT INTO totp_credentials (user_id, secret_encrypted) "
                "SELECT id, 'not-a-fernet-token' FROM users WHERE email = 'corrupt@example.com'"
            )
        )
    oidc_before = await _read_stored("oidc_providers", "client_secret_encrypted")

    with pytest.raises(RotationError, match=re.escape("totp_credentials.secret_encrypted")):
        await rotate_encryption_key(engine, generate_encryption_key())

    assert await _read_stored("oidc_providers", "client_secret_encrypted") == oidc_before
    assert Fernet(current_key.encode()).decrypt(oidc_before.encode()).decode() == _OIDC_SECRET
    async with engine.begin() as connection:
        assert await read_fingerprint(connection, FINGERPRINT_TABLE) is None


async def test_rotation_refuses_a_key_equal_to_the_current_one(current_key):
    """Rotating onto the same key would report success while changing nothing"""
    await _store_secrets(current_key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    with pytest.raises(RotationError, match="already in use"):
        await rotate_encryption_key(engine, current_key)

    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before


async def test_rotation_refuses_a_malformed_key(current_key):
    """A truncated or mistyped key fails before anything is written"""
    await _store_secrets(current_key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    with pytest.raises(RotationError, match="not a valid Fernet key"):
        await rotate_encryption_key(engine, "not-a-key")

    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before


async def test_rotation_refuses_when_the_current_key_reads_nothing(key_file, monkeypatch):
    """A deployment whose resolved key is not the one the data is under fails up front"""
    data_key = generate_encryption_key()
    await _store_secrets(data_key)

    # Resolve a third key, which is neither the one the data is under nor the target
    key_file.write_text(generate_encryption_key())
    monkeypatch.delenv(encryption.KEY_ENV_VAR, raising=False)
    encryption._app_key.cache_clear()
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    with pytest.raises(RotationError, match="does not decrypt the stored secrets"):
        await rotate_encryption_key(engine, generate_encryption_key())

    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before
    encryption._app_key.cache_clear()


async def test_rotation_refuses_while_the_app_role_is_connected(current_key):
    """A serving app would write secrets under the old key mid-rotation, so this refuses"""
    await _store_secrets(current_key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    # An open session as the app role is what a running app looks like from the database
    async with ScopedSession() as app_session:
        await app_session.execute(text("SELECT 1"))

        with pytest.raises(RotationError, match=r"the app or the bank sync worker is still connected to the database\. Stop both"):
            await rotate_encryption_key(engine, generate_encryption_key())

    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before


async def test_rotation_finishes_an_interrupted_run(current_key, key_file):
    """Re-running after a crash between the commit and the file removal clears the file

    The data and the record are already under the new key, so there is nothing to rewrite
    and the stale key file is all that is left of the interrupted run
    """
    new_key = generate_encryption_key()
    await _store_secrets(new_key)
    async with engine.begin() as connection:
        await record_fingerprint(connection, new_key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    rewritten = await rotate_encryption_key(engine, new_key)

    assert rewritten is None
    assert not key_file.exists()
    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before


async def test_rotation_refuses_a_key_that_only_differs_by_whitespace(key_file, monkeypatch):
    """The same key with a trailing newline is the same key, so rotating onto it is refused

    An env file or a mounted secret supplies the key that way, and the newline decodes to
    the same bytes, so accepting it would re-encrypt everything under the key already in
    use. The deployment here configures the key through the environment alone, which is
    the one that reaches this refusal rather than the resolver's conflict check
    """
    key = generate_encryption_key()
    monkeypatch.setenv(encryption.KEY_ENV_VAR, f"{key}\n")
    encryption._app_key.cache_clear()
    await _store_secrets(key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    with pytest.raises(RotationError, match="already in use"):
        await rotate_encryption_key(engine, key)

    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before
    encryption._app_key.cache_clear()


async def test_rotation_rewrites_nothing_on_an_empty_database(current_key):
    """A deployment with no secrets yet rotates to a zero count rather than failing"""
    rewritten = await rotate_encryption_key(engine, generate_encryption_key())

    assert rewritten == {
        ("auth_sessions", "provider_refresh_token"): 0,
        ("bank_authorizations", "credentials_encrypted"): 0,
        ("bank_connections", "credential_encrypted"): 0,
        ("oidc_authorization_requests", "signup_token"): 0,
        ("oidc_providers", "client_secret_encrypted"): 0,
        ("totp_credentials", "secret_encrypted"): 0,
    }


async def test_rotation_refuses_a_database_with_no_key_record(current_key):
    """Rotating before the migrations run is refused rather than dying at the last write"""
    await _store_secrets(current_key)
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")
    async with engine.begin() as connection:
        await connection.execute(text(f"DROP TABLE {FINGERPRINT_TABLE}"))
    try:
        with pytest.raises(RotationError, match="schema is behind this version"):
            await rotate_encryption_key(engine, generate_encryption_key())

        assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before
    finally:
        # Postgres drops a table's privileges with the table, and creating it back from the
        # model restores no grant, so the app role's read is re-granted the way the
        # migration grants it. Without this the table stays unreadable to that role for
        # every later test in this worker
        async with engine.begin() as connection:
            await connection.run_sync(EncryptionKeyFingerprint.__table__.create)
            await connection.run_sync(grant_global_read_table, FINGERPRINT_TABLE)

    # Startup reads the record as the app role, so prove the rebuild restored that read
    # rather than leaving the table unreadable for the rest of this worker's run
    async with ScopedSession() as app_session:
        await app_session.execute(text(f"SELECT fingerprint FROM {FINGERPRINT_TABLE}"))  # noqa: S608


def test_the_command_refuses_no_key(monkeypatch):
    """Run with nothing after the command name, it says how to call it"""
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key"])

    with pytest.raises(SystemExit) as raised:
        main()

    assert "Usage:" in str(raised.value)


def test_the_command_refuses_a_blank_key(monkeypatch):
    """An empty or whitespace argument is refused rather than treated as a key

    A shell expanding an unset variable produces exactly this, so it reaches the command
    as an argument that is present but holds nothing
    """
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", "   "])

    with pytest.raises(SystemExit) as raised:
        main()

    assert "Usage:" in str(raised.value)


def test_the_command_refuses_more_than_one_argument(monkeypatch):
    """An unquoted key that the shell split is refused rather than half used"""
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", "one", "two"])

    with pytest.raises(SystemExit) as raised:
        main()

    assert "Usage:" in str(raised.value)


def _stand_in_rotation(recorder: dict, result=None, error: Exception | None = None):
    """Return a stand-in for the rotation that records its key and returns a fixed result

    Args:
        recorder: Mapping the stand-in writes the key it received into
        result: What the stand-in returns, standing for the rows it rewrote
        error: Raised instead of returning, standing for a refused rotation
    """

    async def rotation(_engine, new_key):
        recorder["key"] = new_key
        if error is not None:
            raise error
        return result

    return rotation


def test_the_command_forwards_a_real_key_unchanged(monkeypatch, capsys):
    """A real key reaches the rotation exactly as given

    The placeholder arguments the refusal tests use would not catch a parse that mishandled
    the url-safe base64 a Fernet key is made of, or its trailing padding
    """
    key = generate_encryption_key()
    recorder: dict[str, str] = {}
    monkeypatch.setattr(
        "scripts.rotate_app_encryption_key.rotate_encryption_key",
        _stand_in_rotation(recorder, result={}),
    )
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", key])

    main()

    assert recorder["key"] == key


def test_a_successful_rotation_reports_the_counts_and_the_step_left(monkeypatch, capsys):
    """The person running the server sees what changed, then the instruction framed so it is hard to miss"""
    recorder: dict[str, str] = {}
    monkeypatch.setattr(
        "scripts.rotate_app_encryption_key.rotate_encryption_key",
        _stand_in_rotation(recorder, result={("totp_credentials", "secret_encrypted"): 3}),
    )
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", generate_encryption_key()])

    main()

    printed = capsys.readouterr()
    assert "totp_credentials.secret_encrypted: 3 row(s) re-encrypted" in printed.out
    assert "Set APP_ENCRYPTION_KEY to the new key" in printed.err
    assert "####" in printed.err


def test_an_already_applied_rotation_says_nothing_was_re_encrypted(monkeypatch, capsys):
    """Re-running after an interrupted rotation reports that, rather than a row count"""
    recorder: dict[str, str] = {}
    monkeypatch.setattr(
        "scripts.rotate_app_encryption_key.rotate_encryption_key",
        _stand_in_rotation(recorder, result=None),
    )
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", generate_encryption_key()])

    main()

    printed = capsys.readouterr()
    assert "already under this key" in printed.err
    assert "row(s) re-encrypted" not in printed.out


def test_a_refused_rotation_is_framed_and_exits_nonzero(monkeypatch, capsys):
    """A refusal is framed like the reminder, and the command fails rather than reporting success

    The exit code is what a script wrapping this reads, so reporting zero here would make a
    refused rotation look like a completed one
    """
    recorder: dict[str, str] = {}
    monkeypatch.setattr(
        "scripts.rotate_app_encryption_key.rotate_encryption_key",
        _stand_in_rotation(recorder, error=RotationError("Refusing to rotate: a stated reason")),
    )
    monkeypatch.setattr("sys.argv", ["rotate_app_encryption_key", generate_encryption_key()])

    with pytest.raises(SystemExit) as raised:
        main()

    assert raised.value.code == 1
    printed = capsys.readouterr()
    assert "Refusing to rotate: a stated reason" in printed.err
    assert "####" in printed.err


async def test_rotation_finishes_an_interrupted_run_after_the_new_key_is_set(key_file, monkeypatch):
    """The cleanup is reachable once the person running the server has already set the new key

    That is the state the instructions leave them in: the rotation committed, the stale key
    file survived, and setting the variable makes the two key sources disagree. Deciding the
    resume from the key sources rather than the database would refuse here
    """
    new_key = generate_encryption_key()
    await _store_secrets(new_key)
    async with engine.begin() as connection:
        await record_fingerprint(connection, new_key)

    key_file.write_text(generate_encryption_key())
    monkeypatch.setenv(encryption.KEY_ENV_VAR, new_key)
    encryption._app_key.cache_clear()
    stored_before = await _read_stored("totp_credentials", "secret_encrypted")

    rewritten = await rotate_encryption_key(engine, new_key)

    assert rewritten is None
    assert not key_file.exists()
    assert await _read_stored("totp_credentials", "secret_encrypted") == stored_before
    encryption._app_key.cache_clear()


async def test_rotation_refuses_a_schema_missing_an_encrypted_table(current_key):
    """A database behind this version is refused rather than aborting mid-transaction

    Every other column would already have been re-encrypted by the time the missing one
    raised, so the failure would arrive as a bare database error rather than a refusal
    """
    await _store_secrets(current_key)
    stored_before = await _read_stored("oidc_providers", "client_secret_encrypted")
    async with engine.begin() as connection:
        await connection.execute(text("DROP TABLE totp_credentials"))
    try:
        with pytest.raises(RotationError, match="schema is behind this version"):
            await rotate_encryption_key(engine, generate_encryption_key())

        assert await _read_stored("oidc_providers", "client_secret_encrypted") == stored_before
    finally:
        async with engine.begin() as connection:
            await connection.run_sync(TotpCredential.__table__.create)
            await connection.run_sync(grant_auth_table, "totp_credentials")

    # Startup and the auth flows read this table as the app role, so prove the rebuild
    # restored that access rather than leaving it unreadable for the rest of this worker
    async with ScopedSession() as app_session:
        await app_session.execute(text("SELECT user_id FROM totp_credentials"))


async def test_a_key_file_that_cannot_be_removed_still_reports_the_rotation(current_key, key_file, monkeypatch):
    """A rotation that committed is reported even when the stale key file survives

    Raising instead would lose the row counts and the closing instruction, and tell
    the person running the server the run failed when the data has already moved
    """
    await _store_secrets(current_key)

    def refuse_the_unlink(_self, **_kwargs):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr("pathlib.Path.unlink", refuse_the_unlink)

    rewritten = await rotate_encryption_key(engine, generate_encryption_key())

    assert rewritten == {
        ("auth_sessions", "provider_refresh_token"): 1,
        ("bank_authorizations", "credentials_encrypted"): 1,
        ("bank_connections", "credential_encrypted"): 1,
        ("oidc_authorization_requests", "signup_token"): 1,
        ("oidc_providers", "client_secret_encrypted"): 1,
        ("totp_credentials", "secret_encrypted"): 1,
    }
