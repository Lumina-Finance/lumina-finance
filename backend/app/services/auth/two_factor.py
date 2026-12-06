"""Two-factor enrolment and management flows spanning TOTP and recovery codes"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.auth import RecoveryCode, TotpCredential, WebauthnCredential
from app.models.user import User
from app.services.auth.recovery_codes import (
    activate_pending_recovery_codes,
    consume_recovery_code,
    delete_recovery_codes,
    generate_recovery_codes,
    has_active_recovery_codes,
    has_pending_recovery_codes,
    staging_cutoff,
)
from app.services.auth.sessions import delete_all_user_auth_sessions, delete_other_user_auth_sessions, lock_user_for_session_changes
from app.services.auth.step_up import verify_step_up
from app.services.auth.totp import (
    disable_totp,
    is_pending_totp_code_valid,
    is_totp_enabled,
    is_user_totp_code_valid,
    mark_totp_confirmed,
)
from app.services.auth.webauthn import is_passkey_registered, remove_passkey, revoke_all_passkeys
from app.services.bank_sync.two_factor_requirement import (
    REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL,
    TOTP_REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL,
    refuse_leaving_bank_sync_unprotected,
)

# Shared message so disabling and regenerating reject identically when 2FA is off
_NOT_ENABLED_DETAIL = "Two-factor authentication is not enabled"

# Which factor kind verified, since flows respond differently to a recovery code than to a
# routine factor
SECOND_FACTOR_TOTP = "totp"
SECOND_FACTOR_RECOVERY_CODE = "recovery_code"
SECOND_FACTOR_PASSKEY = "passkey"


async def prune_stale_factor_staging(db: AsyncSession) -> None:
    """Delete every user's expired pending authenticators, passkeys and recovery codes

    A staged factor is already refused once it expires, so deleting it only clears leftover rows.
    Confirmed factors and active recovery codes are preserved. The caller commits

    Args:
        db: Active database session
    """
    cutoff = staging_cutoff()
    for model, is_staged in (
        (WebauthnCredential, WebauthnCredential.confirmed_at.is_(None)),
        (TotpCredential, TotpCredential.confirmed_at.is_(None)),
        (RecoveryCode, RecoveryCode.pending.is_(True)),
    ):
        await db.execute(delete(model).where(is_staged, model.created_at < cutoff))


async def verify_login_second_factor(db: AsyncSession, user_id: uuid.UUID, code: str) -> str:
    """Verify the second factor presented at login and report which kind matched

    A valid TOTP code passes login unchanged. A recovery code instead is treated as lost
    authenticators: it is consumed, every factor is wiped, all existing sessions are revoked, and
    re-enrolment is required, so the recovery path grants only a fresh restricted session and nothing
    it can ride. The remaining codes stay valid, so an abandoned re-enrol is not a lockout. The caller
    commits, since the wipe and the flag belong to its transaction

    Args:
        db: Active database session
        user_id: User completing the second factor
        code: Submitted TOTP code or recovery code

    Returns:
        The second-factor kind that verified

    Raises:
        HTTPException: Neither a TOTP code nor a recovery code verifies
    """
    if await is_user_totp_code_valid(db, user_id, code):
        return SECOND_FACTOR_TOTP

    if await consume_recovery_code(db, user_id, code):
        await disable_totp(db, user_id)
        await revoke_all_passkeys(db, user_id)
        await delete_all_user_auth_sessions(db, user_id)
        user = await db.get(User, user_id)
        user.second_factor_reenrollment_required = True
        return SECOND_FACTOR_RECOVERY_CODE

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid code")


async def _enable_totp(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Mark the pending TOTP credential confirmed and lift any re-enrolment restriction

    The caller commits, so enabling and unlocking happen together with its other changes

    Raises:
        HTTPException: There is no pending setup to finish
    """
    if not await mark_totp_confirmed(db, user_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No pending two-factor setup to finish")

    user = await db.get(User, user_id)
    user.second_factor_reenrollment_required = False


async def confirm_totp_enrollment(db: AsyncSession, user_id: uuid.UUID, code: str) -> list[str]:
    """Verify the first code, reusing the account's recovery codes or issuing a fresh batch

    Recovery codes are account-level and issued once, so a routine second factor added when a batch
    already exists reuses it and turns the authenticator on now with nothing to acknowledge. A forced
    re-enrol is excluded so it mints a fresh batch, while the first second factor stages a batch and
    leaves two-factor off until the user acknowledges it through complete_totp_enrollment, which keeps
    the account from being half protected

    Args:
        db: Active database session
        user_id: User confirming enrolment
        code: Code from the authenticator app

    Returns:
        The plaintext recovery codes to show once, or an empty list when an existing batch is reused

    Raises:
        HTTPException: No pending setup exists or the code is invalid
    """
    if not await is_pending_totp_code_valid(db, user_id, code):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired code")

    user = await db.get(User, user_id)

    # Reuse the account's batch only for a routine second factor, never during a forced re-enrol, which
    # must mint a fresh batch
    if await has_active_recovery_codes(db, user_id) and not user.second_factor_reenrollment_required:
        await _enable_totp(db, user_id)
        await db.commit()
        return []

    # Stage the first batch so any current set of codes stays usable until the user acknowledges these
    codes = await generate_recovery_codes(db, user_id, pending=True)
    await db.commit()
    return codes


async def complete_totp_enrollment(db: AsyncSession, user_id: uuid.UUID, current_session_id: uuid.UUID) -> None:
    """Turn on two-factor once the user has acknowledged their staged recovery code batch

    The staged codes are promoted and any re-enrolment restriction lifted in the same commit as
    enabling, never leaving it half on. Every other session is signed out in that commit too, so a
    device that signed in before the second factor existed cannot keep its access. When this finishes
    a forced re-enrol it signs out every session, so the recovery path ends in a fresh login rather
    than promoting its restricted session. A staged batch only exists after a confirmed code, so
    requiring it keeps two-factor from being enabled around an unverified secret

    Args:
        db: Active database session
        user_id: User finishing enrolment
        current_session_id: Session that made the request and stays signed in, except after a forced re-enrol

    Raises:
        HTTPException: Enrolment was not confirmed first, or there is no pending setup
    """
    if not await has_pending_recovery_codes(db, user_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Confirm an authenticator code first")

    user = await db.get(User, user_id)
    was_forced_reenrollment = user.second_factor_reenrollment_required

    await _enable_totp(db, user_id)

    # Cleanup can sweep the batch between the check above and here, and promoting none would delete
    # the active codes and enable two-factor with no codes saved, so that rolls the whole step back
    if not await activate_pending_recovery_codes(db, user_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Confirm an authenticator code first")

    # A forced re-enrol grants only a re-enrol session, so completing it signs out everywhere and sends
    # the user back to a fresh login with the new factor
    if was_forced_reenrollment:
        await delete_all_user_auth_sessions(db, user_id)
    else:
        await delete_other_user_auth_sessions(db, user_id, current_session_id)

    await db.commit()


async def disable_two_factor(db: AsyncSession, user: User, password: str, *, code: str | None = None, passkey: dict | None = None) -> None:
    """Disable TOTP after step-up, clearing the recovery codes only when no passkey still relies on them

    Args:
        db: Active database session
        user: Authenticated user disabling two-factor
        password: Account password
        code: A current TOTP code, when stepping up by authenticator
        passkey: A passkey assertion, when stepping up by passkey

    Raises:
        HTTPException: Two-factor is not enabled, the step-up check fails, or bank connections rely on
            the authenticator as the account's last second factor
    """
    if not await is_totp_enabled(db, user.id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_NOT_ENABLED_DETAIL)

    # Asked before the step-up too, so nobody spends a code only to be refused
    await refuse_leaving_bank_sync_unprotected(db, user.id, TOTP_REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL, without_totp=True)
    await verify_step_up(db, user, password, code=code, passkey=passkey)

    # Asked again under the user's row, so two removals at once can't each leave the other's factor as the last
    await lock_user_for_session_changes(db, user.id)
    await refuse_leaving_bank_sync_unprotected(db, user.id, TOTP_REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL, without_totp=True)
    await disable_totp(db, user.id)

    # The recovery batch is shared with passkeys, so keep it while a passkey still relies on it
    if not await is_passkey_registered(db, user.id):
        await delete_recovery_codes(db, user.id)
    await db.commit()


async def remove_passkey_with_step_up(
    db: AsyncSession,
    user: User,
    current_session_id: uuid.UUID,
    passkey_id: uuid.UUID,
    password: str,
    *,
    code: str | None = None,
    passkey: dict | None = None,
) -> None:
    """Remove a passkey after step-up and sign out every other session

    The recovery codes go too, but only when no factor survives. The removal, that drop and the
    sign-outs commit together, so a failure keeps the passkey and every session

    Args:
        db: Active database session
        user: Authenticated user removing the passkey
        current_session_id: Session that made the request and stays signed in
        passkey_id: Passkey to remove
        password: Account password
        code: A current TOTP code, when stepping up by authenticator
        passkey: A passkey assertion, when stepping up by passkey

    Raises:
        HTTPException: The passkey is missing, the step-up check fails, or bank connections rely on the
            passkey as the account's last second factor
    """
    # Asked before the step-up too, so nobody spends a code only to be refused
    await refuse_leaving_bank_sync_unprotected(db, user.id, REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL, without_passkey_id=passkey_id)
    await verify_step_up(db, user, password, code=code, passkey=passkey)

    # Asked again under the user's row, so two removals at once can't each leave the other's factor as the last
    await lock_user_for_session_changes(db, user.id)
    await refuse_leaving_bank_sync_unprotected(db, user.id, REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL, without_passkey_id=passkey_id)
    await remove_passkey(db, user.id, passkey_id)

    # The recovery batch is shared, so drop it only once removal leaves no second factor at all
    if not await is_totp_enabled(db, user.id) and not await is_passkey_registered(db, user.id):
        await delete_recovery_codes(db, user.id)

    # A device that signed in with the removed passkey, or one an attacker holds, must not stay signed in
    await delete_other_user_auth_sessions(db, user.id, current_session_id)
    await db.commit()


async def regenerate_recovery_codes(
    db: AsyncSession, user: User, password: str, *, code: str | None = None, passkey: dict | None = None
) -> list[str]:
    """Stage a fresh recovery code batch after step-up reauthentication

    The batch is staged, so the current codes keep working until the user acknowledges the new ones
    through confirm_recovery_codes. Abandoning the screen therefore never strands the account

    Args:
        db: Active database session
        user: Authenticated user regenerating codes
        password: Account password
        code: A current TOTP code, when stepping up by authenticator
        passkey: A passkey assertion, when stepping up by passkey

    Returns:
        The fresh plaintext recovery codes to show once

    Raises:
        HTTPException: No second factor is enabled, or the step-up check fails
    """
    if not await is_totp_enabled(db, user.id) and not await is_passkey_registered(db, user.id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_NOT_ENABLED_DETAIL)

    await verify_step_up(db, user, password, code=code, passkey=passkey)
    codes = await generate_recovery_codes(db, user.id, pending=True)
    await db.commit()
    return codes


async def confirm_recovery_codes(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Activate a staged recovery code batch once the user acknowledges it

    Promotes the pending batch and discards the superseded active codes. A staged batch only exists
    after a step-up regeneration, so requiring it keeps this from wiping the active codes

    Args:
        db: Active database session
        user_id: User confirming the new codes

    Raises:
        HTTPException: There is no staged batch to confirm
    """
    if not await has_pending_recovery_codes(db, user_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No pending recovery codes to confirm")

    # Promoting none, after the batch was swept since the check above, would leave the account with no codes
    if not await activate_pending_recovery_codes(db, user_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No pending recovery codes to confirm")
    await db.commit()
