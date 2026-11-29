"""Login service"""

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import current_user_id_ctx
from app.models.user import User
from app.schemas.auth import LoginRequest
from app.services.auth.account_lockout import (
    claim_attempt,
    confirm_failed_attempt,
    get_password_credential,
    release_attempt,
)
from app.services.auth.password_helpers import hash_dummy_password_for_timing, is_password_valid
from app.services.auth.user_lookup import find_user_id_by_email


async def login(db: AsyncSession, data: LoginRequest, bucket: str) -> User:
    """Verify the password step of login and enforce account lockout

    The lockout counter is not reset here. A login is only complete once any required second factor
    also passes, so the reset belongs to that final step, otherwise a correct password alone could
    clear a second-factor lockout and the authenticator could be ground

    Args:
        db: Active database session
        data: Login payload with email and password
        bucket: Where the attempt counts, from known_browser.py

    Returns:
        Authenticated user

    Raises:
        HTTPException: Credentials are invalid or the account is temporarily locked
    """
    # The attempt is counted before anything about the account is read, so a locked email answers the
    # same, and as quickly, whether or not an account has it, and a burst of simultaneous attempts
    # cannot check more passwords than the lock allows
    remaining = await claim_attempt(db, data.email, bucket)

    user_id = await find_user_id_by_email(db, data.email)
    credential = await get_password_credential(db, user_id) if user_id else None

    # Ending the lookups' transaction gives the connection back while the hash waits its turn and runs,
    # so a burst of sign-ins cannot empty the pool. Every path ends it, so all of them take the same steps
    await db.commit()

    # An unknown email and an account with no password take the same path as a wrong password: one hash,
    # one counted failure, one answer, and no session revoked, since the lock protects nothing there.
    # Any difference would show which emails have an account
    if credential is None:
        await hash_dummy_password_for_timing()
        await confirm_failed_attempt(db, None, remaining, bucket)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    if not await is_password_valid(data.password, credential.password_hash):
        await confirm_failed_attempt(db, user_id, remaining, bucket)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    # A correct password is not a failure, and a second factor may still follow, so the place it claimed
    # goes back and the final step decides whether the whole sign-in clears the count
    await release_attempt(db, data.email, bucket)

    # Every transaction so far ran before any identity existed and is committed. Adopting the verified
    # identity now stamps it on the next transaction, so loading the user passes the self-only users policy
    current_user_id_ctx.set(user_id)
    user = await db.get(User, user_id)
    return user
