"""Change-password service"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.auth import PasswordCredential
from app.models.user import User
from app.schemas.auth import ChangePasswordRequest
from app.services.auth.account_lockout import get_password_credential, reset_all_failed_attempts
from app.services.auth.password_helpers import hash_password
from app.services.auth.password_reset import void_unused_reset_links
from app.services.auth.sessions import delete_other_user_auth_sessions, lock_user_for_session_changes
from app.services.auth.step_up import verify_sensitive_action_step_up

# Shown as it is in the dialogue or beside the form the change was sent from
REPLACED_MEANWHILE_DETAIL = "Your password was changed while this was saving. Please try again with your current password"


async def change_password(
    db: AsyncSession,
    user: User,
    current_session_id: uuid.UUID,
    data: ChangePasswordRequest,
) -> None:
    """Replace an authenticated user's password after re-verifying who they are

    A password change is a sensitive account change, so when any second factor is active it steps up
    with the current password plus a current factor, a passkey or a TOTP code, counted in the session's
    lockout. With no factor set up the current password alone gates it. The caller commits

    Args:
        db: Active database session
        user: Authenticated user changing their password
        current_session_id: Session that made the request and stays signed in
        data: Current and new password payload, with an optional second factor

    Raises:
        HTTPException: The session's step-up is locked, the current password is wrong or was replaced while
            this ran, or a required second factor is missing or does not verify
    """
    credential = await get_password_credential(db, user.id)
    if credential is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    await verify_sensitive_action_step_up(db, user, data.current_password, code=data.code, passkey=data.passkey)

    # The step-up has committed, so hashing before the writes below holds no connection while it waits its turn
    password_hash = await hash_password(data.new_password)

    # The user's row comes before every other row this writes, as in an email change being confirmed, so the
    # two at once wait for each other rather than deadlock
    await lock_user_for_session_changes(db, user.id)

    # A reset or another change can have saved since the step-up, so the current password it checked is no
    # longer the account's. The column is read on its own, since the loaded row keeps the hash it was read with
    stored_hash = await db.scalar(select(PasswordCredential.password_hash).where(PasswordCredential.user_id == user.id))
    if stored_hash != credential.password_hash:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=REPLACED_MEANWHILE_DETAIL)
    credential.password_hash = password_hash
    credential.password_algo = "argon2id"  # noqa: S105

    # The step-up only clears its own session's count, but a changed password proves its owner is here,
    # so no bucket of the email keeps a lock earned against the old one
    await reset_all_failed_attempts(db, user.email)

    # A link emailed before the change would otherwise still replace the new password
    await void_unused_reset_links(db, user.id)

    # Sign the user out of every other device and drop a pending email change, so a leaked password can
    # neither keep a device authenticated nor move the account to another address
    await delete_other_user_auth_sessions(db, user.id, current_session_id)
    await db.commit()
