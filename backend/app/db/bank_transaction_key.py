"""Provision the bank transaction hash key and bind it to the hashes made with it

The database records the key's fingerprint, written by the migration that introduced the hashes.
The migrations and the app refuse to run under any other key, and provisioning refuses to generate
one over a database that has a key. A person running the server who has lost the key accepts the cost of a new one with
reset-key: every statement imported again then brings back the transactions already saved from it, and
bank sync sends the transactions it fetches again back for review and stops correcting or removing the
ones already saved
"""

import asyncio
import sys

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app import bank_transaction_key
from app.config.database import admin_database_url, migration_database_url
from app.db import key_fingerprint

FINGERPRINT_TABLE = "bank_transaction_key_fingerprint"

# What the container's maintenance command is called, run with the stack stopped
RESET_COMMAND = "docker compose run --rm app reset-bank-transaction-hash-key"

# What a reset costs, as a clause that follows "accept that". A bank sync hashes its provider IDs under
# this key as well, and each sync fetches the last days again
RESET_COST = (
    "statements imported again will bring back the transactions already saved from them, "
    "bank sync will send its recently fetched transactions back for review even where you approved them, "
    "and the bank's corrections and removals will stop reaching the transactions already saved"
)


def _key_locations() -> str:
    """Name the two places a key is read from"""
    return f"{bank_transaction_key.KEY_ENV_VAR} or {bank_transaction_key.KEY_FILE}"


def _way_forward() -> str:
    """Say how to recover, and what the one way that keeps no key costs"""
    return (
        f"Restore that key to {_key_locations()}. If it is lost, run `{RESET_COMMAND}` to start over "
        f"with the key now set, or a new one, and accept that {RESET_COST}"
    )


async def holds_bank_transaction_hashes(connection: AsyncConnection) -> bool:
    """Whether any transaction already carries a bank transaction hash

    A schema from before the hash has no such column, and its bank IDs are hashed by the migration
    under whichever key is in place when it runs, so it depends on no key yet
    """
    has_column = await connection.scalar(
        text(
            "SELECT EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'"
            " AND table_name = 'transactions' AND column_name = 'bank_transaction_hash')"
        )
    )
    if not has_column:
        return False
    return await connection.scalar(text("SELECT EXISTS (SELECT FROM public.transactions WHERE bank_transaction_hash IS NOT NULL)"))


async def ensure_key(connection: AsyncConnection) -> None:
    """Generate and persist the key when the deployment has none and the database has none either

    A key that is set or persisted is only checked to be well formed here. Whether it is the one
    the hashes were made with is checked before any migration and at every start, by
    verify_key_matches_hashes

    Args:
        connection: Open connection used to check for a recorded key or saved hashes

    Raises:
        RuntimeError: No key is available and the database records one or holds hashes made with
            one, or could not be checked
    """
    if bank_transaction_key.is_key_available():
        bank_transaction_key.resolve_key(generate=False)
        print("Bank transaction hash key already configured", file=sys.stderr)
        return

    env_var = bank_transaction_key.KEY_ENV_VAR
    try:
        holds_hashes = await holds_bank_transaction_hashes(connection)
        records_key = await key_fingerprint.read_fingerprint(connection, FINGERPRINT_TABLE) is not None
    except SQLAlchemyError as error:
        # Run as the admin role, which may be unable to read the tables. Minting a key is what
        # would break the saved hashes, so refusing is the safe answer
        raise RuntimeError(
            f"No {env_var}, and this database could not be checked for a key it depends on "
            f"({error}). Set {env_var} rather than having one generated here"
        ) from error

    if holds_hashes:
        raise RuntimeError(f"No {env_var}, but this database's bank transaction hashes were made with one. {_way_forward()}")

    # Recorded by the migration but not yet used, so a new key costs nothing. It is still the
    # call of the person running the server, since the missing key may point at a restore that left something else behind
    if records_key:
        raise RuntimeError(
            f"No {env_var}, but this database records the bank transaction hash key it was set up "
            f"with, although no transaction has a hash made with it yet. Restore that key to "
            f"{_key_locations()}, or run `{RESET_COMMAND}` to start over with a new one. Nothing is "
            f"lost by resetting, since no saved transaction depends on the key"
        )

    bank_transaction_key.resolve_key(generate=True)
    print(f"Generated bank transaction hash key at {bank_transaction_key.KEY_FILE}", file=sys.stderr)


async def verify_key_matches_hashes(connection: AsyncConnection) -> None:
    """Raise when the key in hand is not the one the database's hashes were made with

    Args:
        connection: Open connection to the application database

    Raises:
        RuntimeError: There is no key, or the recorded fingerprint names another
    """
    key = bank_transaction_key.resolve_key(generate=False)
    # Before the migration that records one there is no record, and so nothing to refuse
    recorded = await key_fingerprint.read_fingerprint(connection, FINGERPRINT_TABLE)
    if recorded is not None and recorded != bank_transaction_key.key_fingerprint(key):
        raise RuntimeError(
            f"Refusing to start: the bank transaction hashes were made with a different key than the "
            f"one in {_key_locations()}. {_way_forward()}"
        )


async def reset_key(engine: AsyncEngine) -> None:
    """Bind the database to the key now set, or a newly generated one, giving up the old hashes

    The transactions keep their old hashes. No statement or bank sync will match them again, so
    each one imported or fetched again is brought in as new, and the bank's later corrections and
    removals for them find no transaction. A generated key is persisted only once its fingerprint is
    recorded, so a reset that fails before then changes nothing. One that fails while writing the
    key file leaves the database recording a key that is not saved, and runs again once the
    problem is fixed and any partly written key file is deleted

    Args:
        engine: Engine for the migrator role, which owns the fingerprint table
    """
    generated = None
    if bank_transaction_key.is_key_available():
        key = bank_transaction_key.resolve_key(generate=False)
    else:
        generated = bank_transaction_key.generate_key()
        key = bytes.fromhex(generated)

    async with engine.begin() as connection:
        await key_fingerprint.record_fingerprint(connection, FINGERPRINT_TABLE, bank_transaction_key.key_fingerprint(key))

    if generated is not None:
        bank_transaction_key.persist_key(generated)
        print(f"Generated bank transaction hash key at {bank_transaction_key.KEY_FILE}", file=sys.stderr)

    print(f"Recorded the bank transaction hash key now in use. As a result, {RESET_COST}", file=sys.stderr)


async def _run_ensure_key() -> None:
    """Provision against the admin role, which exists before the managed roles are provisioned"""
    engine = create_async_engine(admin_database_url())
    try:
        async with engine.begin() as connection:
            await ensure_key(connection)
    finally:
        await engine.dispose()


async def _run_reset_key() -> None:
    """Reset against the migrator role, which owns the fingerprint table once the schema is built"""
    engine = create_async_engine(migration_database_url())
    try:
        await reset_key(engine)
    finally:
        await engine.dispose()


_COMMANDS = {"ensure-key": _run_ensure_key, "reset-key": _run_reset_key}


def main() -> None:
    """Run the command named as the single command-line argument"""
    if len(sys.argv) != 2 or sys.argv[1] not in _COMMANDS:
        sys.exit(f"Usage: python -m app.db.bank_transaction_key {{{'|'.join(_COMMANDS)}}}")
    asyncio.run(_COMMANDS[sys.argv[1]]())


if __name__ == "__main__":
    main()
