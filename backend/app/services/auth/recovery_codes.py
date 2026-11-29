"""Recovery code generation and single-use redemption"""

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.two_factor import TWO_FACTOR_STAGING_EXPIRE_SECONDS
from app.models.auth import RecoveryCode
from app.services.auth.code_shape import normalize_recovery_code
from app.services.auth.secret_hashing import hash_secret, is_secret_valid

# BIP-39 English wordlist, vendored from bitcoin/bips bip-0039/english.txt
_WORDLIST_PATH = Path(__file__).parent / "bip39_english.txt"
_EXPECTED_WORD_COUNT = 2048
_WORDS = _WORDLIST_PATH.read_text().split()

# Fail loudly if the vendored list is truncated, since that would silently weaken every code
if len(_WORDS) != _EXPECTED_WORD_COUNT:
    raise RuntimeError(f"Expected {_EXPECTED_WORD_COUNT} recovery words, found {len(_WORDS)}")

_RECOVERY_CODE_COUNT = 10
_WORDS_PER_CODE = 4
_RECOVERY_CODE_DIGITS = 3


def staging_cutoff() -> datetime:
    """Return the instant a staged authenticator, passkey or recovery batch created earlier has expired by

    Shared by the confirm steps, which refuse anything older, and the cleanup, which deletes it, so a
    staged factor stops working at the same moment whether or not its row is gone yet
    """
    return datetime.now(UTC) - timedelta(seconds=TWO_FACTOR_STAGING_EXPIRE_SECONDS)


def _build_recovery_code() -> str:
    """Return one recovery code as four words and a zero-padded number, joined by hyphens"""
    words = "-".join(secrets.choice(_WORDS) for _ in range(_WORDS_PER_CODE))
    number = secrets.randbelow(10**_RECOVERY_CODE_DIGITS)
    return f"{words}-{number:0{_RECOVERY_CODE_DIGITS}d}"


async def delete_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Delete every recovery code for the user

    The caller commits so disabling and regenerating stay atomic with their other changes

    Args:
        db: Active database session
        user_id: User whose codes are cleared
    """
    await db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id))


async def delete_pending_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Delete only the staged recovery codes, leaving any active batch in force

    The caller commits, so discarding a stale staged batch stays atomic with starting a fresh enrolment

    Args:
        db: Active database session
        user_id: User whose staged codes are cleared
    """
    await db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(True)))


async def generate_recovery_codes(db: AsyncSession, user_id: uuid.UUID, *, pending: bool = False) -> list[str]:
    """Issue a fresh batch of recovery codes and return the plaintext

    The plaintext is shown to the user once and never stored, only the hashes are kept. A pending
    batch is staged for enrolment and leaves any active batch usable until completion, while a
    non-pending batch replaces the whole set at once. The caller commits

    Args:
        db: Active database session
        user_id: User receiving the codes
        pending: Whether to stage the batch as pending rather than replace the active set

    Returns:
        The plaintext recovery codes to display once
    """
    # Hashed before this function's own delete, so the old batch's rows stay unlocked while the hashes wait their turn
    codes = [_build_recovery_code() for _ in range(_RECOVERY_CODE_COUNT)]
    code_hashes = [await hash_secret(code) for code in codes]

    if pending:
        # Replace only a prior staged batch so the active codes keep working until completion
        await delete_pending_recovery_codes(db, user_id)
    else:
        await delete_recovery_codes(db, user_id)

    for code_hash in code_hashes:
        db.add(RecoveryCode(user_id=user_id, code_hash=code_hash, pending=pending))

    return codes


async def activate_pending_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> int:
    """Promote the staged batch to active, discarding the superseded active codes

    The caller commits so promotion is atomic with enabling the new authenticator

    Args:
        db: Active database session
        user_id: User whose pending batch becomes active

    Returns:
        The number of pending codes promoted, so the caller can reject a confirm whose batch has vanished
    """
    await db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(False)))
    result = await db.execute(update(RecoveryCode).where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(True)).values(pending=False))
    return result.rowcount


async def has_active_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Return whether the account already holds an active recovery batch

    This is the signal that a second factor is already established, so registering another factor
    reuses the existing shared codes instead of issuing a new batch

    Args:
        db: Active database session
        user_id: User to check

    Returns:
        Whether at least one active recovery code exists
    """
    # Probe for a single row rather than counting the whole batch
    result = await db.execute(select(RecoveryCode.id).where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(False)).limit(1))
    return result.first() is not None


async def has_pending_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Return whether an unexpired staged batch exists, the signal that enrolment was confirmed

    A batch older than the staging lifetime counts as absent, so every step that acknowledges one refuses
    it even before cleanup deletes it

    Args:
        db: Active database session
        user_id: User to check

    Returns:
        Whether at least one pending recovery code exists
    """
    # Probe for a single row rather than counting the whole batch
    result = await db.execute(
        select(RecoveryCode.id)
        .where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(True), RecoveryCode.created_at >= staging_cutoff())
        .limit(1)
    )
    return result.first() is not None


async def consume_recovery_code(db: AsyncSession, user_id: uuid.UUID, code: str) -> bool:
    """Redeem one active recovery code by deleting its row

    Argon2 salts each hash, so the submitted code is verified against each active code rather than
    matched by equality. The scan is scoped to the user and skips staged codes, and the match is
    deleted so a code is single use. The caller commits

    Args:
        db: Active database session
        user_id: User redeeming the code
        code: Submitted recovery code

    Returns:
        Whether a matching active code existed and was claimed, false at once for text of any other shape
    """
    # Each check below is a slow hash, so text that cannot be a recovery code, such as a mistyped
    # authenticator code, is refused before any code is read or hashed
    code = normalize_recovery_code(code)
    if code is None:
        return False

    active_codes_query = select(RecoveryCode).where(RecoveryCode.user_id == user_id, RecoveryCode.pending.is_(False))
    result = await db.execute(active_codes_query)
    for recovery_code in result.scalars():
        if await is_secret_valid(code, recovery_code.code_hash):
            # Claim the row with a conditional delete so two concurrent redemptions of the same code
            # cannot both succeed, the loser matches no row and is rejected cleanly rather than raising
            # on a stale ORM delete
            claimed = await db.execute(delete(RecoveryCode).where(RecoveryCode.id == recovery_code.id))
            return claimed.rowcount == 1

    return False
