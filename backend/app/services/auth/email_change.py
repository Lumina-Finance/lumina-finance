"""Email change service: a signed-in user asks for a new address, and the link emailed to it confirms the change"""

import hashlib
import logging
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import NamedTuple

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func as sa_func

from app.config.email_change import EMAIL_CHANGE_DAILY_LIMIT, EMAIL_CHANGE_MONTHLY_LIMIT, EMAIL_CHANGE_TOKEN_EXPIRE_SECONDS
from app.config.runtime import APP_URL
from app.database import current_user_id_ctx
from app.email_change_hook import EmailChange, notify_email_change
from app.models.auth import EmailChangeRequest, EmailChangeRequestRecord, PasswordResetToken
from app.models.user import User
from app.services.auth.account_lockout import reset_all_failed_attempts
from app.services.auth.password_reset import hold_reset_issuance
from app.services.auth.sessions import delete_all_user_auth_sessions, lock_user_for_session_changes
from app.services.auth.signup import INVALID_LINK_DETAIL
from app.services.auth.token_hashing import hash_token
from app.services.auth.user_lookup import find_user_id_by_email
from app.services.email import get_email_sender, render_email_change_email, render_email_change_notice_email
from app.signup_check_hook import SignupKind, is_signup_allowed
from app.utils.dates import format_day, resolve_timezone

logger = logging.getLogger(__name__)

# 32 random bytes give a 256-bit token, infeasible to guess so a fast hash resists leaks
_TOKEN_BYTES = 32
_CONFIRM_PATH = "/confirm-new-email"

# Shown under the Email field as the server sends it
_UNCHANGED_EMAIL_DETAIL = "This is already your email address. Please enter a different one"

# The rolling windows the daily and 30-day caps count requests over
_DAILY_WINDOW = timedelta(days=1)
_MONTHLY_WINDOW = timedelta(days=30)

# Shown wherever a capped request is refused, naming the day in the account's own timezone
_CAPPED_DETAIL = "You can change your email address again on {day}"

# The namespace separates this protocol's lock inputs from other advisory lock protocols
_REQUEST_LOCK_NAMESPACE = b"lumina:email-change-request:"


def reject_unchanged_email(user: User, new_email: str) -> None:
    """Refuse the address the account already has, spelled exactly as it is stored

    Runs before the step-up, so a request that changes nothing spends neither a proof nor a password
    attempt. Only the same spelling is refused, after validation has lower-cased the domain. The same address
    with other capitals before the @ is a change

    Args:
        user: Account asking for the change
        new_email: Address the account asks for

    Raises:
        HTTPException: The address is the account's current one
    """
    if new_email == user.email:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_UNCHANGED_EMAIL_DETAIL)


class EmailChangePause(NamedTuple):
    """Why an account cannot ask for an email change now, and when it can again"""

    # The sentence a refusal shows, naming the day in the account's own timezone
    reason: str
    reopens_at: datetime


async def find_email_change_pause(db: AsyncSession, user: User) -> EmailChangePause | None:
    """Return the pause on an account that has used its daily or 30-day allowance of email change requests

    The same whatever address the account would ask for. A full window opens again when the oldest
    request it still has to drop leaves it, and the account waits for the later of the two windows

    Args:
        db: Active database session
        user: Account that would ask for the change

    Returns:
        The pause, or None when the account may ask now
    """
    now = datetime.now(UTC)
    caps = ((EMAIL_CHANGE_DAILY_LIMIT, _DAILY_WINDOW), (EMAIL_CHANGE_MONTHLY_LIMIT, _MONTHLY_WINDOW))
    records_query = (
        select(EmailChangeRequestRecord.created_at)
        .where(EmailChangeRequestRecord.user_id == user.id, EmailChangeRequestRecord.created_at > now - _MONTHLY_WINDOW)
        .order_by(EmailChangeRequestRecord.created_at.desc())
    )
    newest_first = (await db.scalars(records_query)).all()
    reopenings = []
    for limit, window in caps:
        counted = [made_at for made_at in newest_first if made_at > now - window]
        if len(counted) >= limit:
            reopenings.append(counted[limit - 1] + window)
    if not reopenings:
        return None
    reopens_at = max(reopenings)
    day = reopens_at.astimezone(resolve_timezone(user.tz)).date()
    return EmailChangePause(reason=_CAPPED_DETAIL.format(day=format_day(day)), reopens_at=reopens_at)


async def reject_capped_email_change(db: AsyncSession, user: User) -> None:
    """Refuse an account that has used its daily or 30-day allowance of email change requests

    Runs before the step-up, so a refused request spends neither a proof nor a password attempt

    Args:
        db: Active database session
        user: Account asking for the change

    Raises:
        HTTPException 429: A cap is reached, saying the day the account can ask again
    """
    pause = await find_email_change_pause(db, user)
    if pause is not None:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=pause.reason)


async def request_email_change(db: AsyncSession, user: User, new_email: str, background_tasks: BackgroundTasks) -> None:
    """Store the account's request for a new address and email its confirmation link once the response is out

    The account has one pending request, so a new one replaces the old one and its link stops working.
    Every request under the caps asks the installed sign-up check, runs the same statements and stores a
    row, whether or not another account uses the address and whatever the check answers, and only the send differs.
    It runs after the response. An address another account uses, or one the check refuses, is sent
    nothing, so the endpoint never reveals which addresses are registered or refused. The same address
    in other capitals as the account's own is free, since it is the account that holds it, and the
    check is asked about it too

    Args:
        db: Active database session
        user: Account asking for the change
        new_email: Address the account asks for
        background_tasks: Runs the send once the response is out

    Raises:
        HTTPException: The account is at a cap on requests, or a change that ends its sessions was saved while
            this request ran
    """
    user_id, key_version = user.id, user.saved_copy_key_version
    # Asked before any query, as sign-up does. Every step-up commits before this action runs, so a
    # slow check holds no database connection while it waits. A refused request still runs and stores
    # everything an allowed one does, so it must never skip a record a cap on requests keeps
    allowed = await is_signup_allowed(new_email, SignupKind.EMAIL_CHANGE)

    # The account's requests queue on a lock of their own until the commit, so two at the cap cannot
    # both pass. Nothing else takes it, so it adds no lock order another flow could cross.
    # The check is repeated here because the one before the step-up held nothing. Only a request racing
    # another of the same account's is refused here, after its step-up was spent
    lock_digest = hashlib.blake2b(_REQUEST_LOCK_NAMESPACE + user_id.bytes, digest_size=8).digest()
    await db.execute(select(sa_func.pg_advisory_xact_lock(int.from_bytes(lock_digest, byteorder="big", signed=True))))
    await reject_capped_email_change(db, user)

    raw_token = secrets.token_urlsafe(_TOKEN_BYTES)
    holder_id = await find_user_id_by_email(db, new_email)

    # Ending the account's sessions drops its pending request and raises the saved copy key number. A
    # password change committed while the check above waited had nothing to drop yet, so storing the
    # request now would leave a link that still works after the new password. A raised number refuses it
    await lock_user_for_session_changes(db, user_id)
    if await db.scalar(select(User.saved_copy_key_version).where(User.id == user_id)) != key_version:
        # No bearer challenge, since the app would renew its session and resend a step-up already spent
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Reauthentication required")

    # Every request is recorded, an address another account uses or the check refuses included, so the
    # caps count the same whatever was asked for
    db.add(EmailChangeRequestRecord(user_id=user_id, created_at=datetime.now(UTC)))
    stored = insert(EmailChangeRequest).values(
        id=uuid.uuid4(),
        user_id=user_id,
        new_email=new_email,
        token_hash=hash_token(raw_token),
        expires_at=datetime.now(UTC) + timedelta(seconds=EMAIL_CHANGE_TOKEN_EXPIRE_SECONDS),
    )
    await db.execute(
        stored.on_conflict_do_update(
            index_elements=[EmailChangeRequest.user_id],
            set_={
                "new_email": stored.excluded.new_email,
                "token_hash": stored.excluded.token_hash,
                "expires_at": stored.excluded.expires_at,
                "created_at": sa_func.now(),
            },
        )
    )
    await db.commit()

    if allowed and (holder_id is None or holder_id == user_id):
        background_tasks.add_task(_send_confirmation_email, new_email, raw_token)


async def _send_confirmation_email(recipient: str, raw_token: str) -> None:
    """Email the confirmation link to the new address, keeping the stored request when the send fails"""
    try:
        # The raw token only ever leaves the server inside the emailed link
        confirm_link = f"{APP_URL}{_CONFIRM_PATH}?token={raw_token}"
        message = render_email_change_email(confirm_link, EMAIL_CHANGE_TOKEN_EXPIRE_SECONDS // 60)
        await get_email_sender().send(recipient, message)
    except Exception as error:
        # Best-effort after the response. Only the class is logged, since the mail library's error text can
        # quote the address. The request stays stored, because a taken address is sent nothing and keeps
        # its row, so dropping the row here would make a free address's stored state differ from a taken one's
        logger.warning("Email change confirmation failed to send: %s", type(error).__name__)


async def confirm_email_change(db: AsyncSession, token: str, background_tasks: BackgroundTasks) -> str:
    """Change the account's address to the one its emailed link was sent to, and end every session

    The link works once, and opening it needs no session, since the person opening it may be signed out.
    Confirming proves control of the new mailbox. The change then ends every session of the account,
    marks its unused password reset links used and clears the sign-in lockout counts of every bucket for both addresses,
    so nothing started under the old address outlives it. The old address is told afterwards

    Args:
        db: Active database session
        token: Raw token from the emailed link
        background_tasks: Runs the notice to the old address once the response is out

    Returns:
        The address the account has now

    Raises:
        HTTPException: The link is unknown, expired, replaced or already used, the account's sessions were
            ended since the request, or another account has taken the address since
    """
    request_query = select(EmailChangeRequest.id, EmailChangeRequest.user_id).where(
        EmailChangeRequest.token_hash == hash_token(token),
        EmailChangeRequest.expires_at > sa_func.now(),
    )
    live = (await db.execute(request_query)).first()
    if live is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL)

    # The lookup ran before any identity existed, so close that transaction and adopt the account's, since
    # the transaction that follows is stamped with it for the self-only users policy
    current_user_id_ctx.set(live.user_id)
    await db.commit()

    user_id = live.user_id
    old_email = await db.scalar(select(User.email).where(User.id == user_id))

    # Held to the commit, so a reset request for the old address either commits its link before this
    # change marks the account's links used below, or waits and then finds no account under that address.
    # Taken before the account's row, so this wait never holds a row lock a reset request could queue behind
    await hold_reset_issuance(db, old_email)

    # Every flow that ends the account's sessions takes the user's row and then deletes the pending request,
    # so this takes them in the same order. Behind such a flow, the claim below finds no request
    await lock_user_for_session_changes(db, user_id)

    # The claim is a single conditional delete, so of two simultaneous confirmations only one gets the row
    claim_query = (
        delete(EmailChangeRequest)
        .where(
            EmailChangeRequest.id == live.id,
            EmailChangeRequest.token_hash == hash_token(token),
            EmailChangeRequest.expires_at > sa_func.now(),
        )
        .returning(EmailChangeRequest.new_email)
    )
    new_email = await db.scalar(claim_query)
    if new_email is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL)

    # Another account can take the address between the request and now, and the unique index turns that
    # race into the same refusal as any other failed link
    try:
        await db.execute(update(User).where(User.id == user_id).values(email=new_email))
    except IntegrityError as error:
        await db.rollback()
        await _drop_request(db, token)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL) from error

    await reset_all_failed_attempts(db, old_email)
    await reset_all_failed_attempts(db, new_email)

    # A reset link is tied to the account rather than the address, so one sent to the old mailbox would
    # still sign someone in after the change. The lock above means every link issued for the old address
    # has committed by now, so this reaches them all
    await db.execute(
        update(PasswordResetToken)
        .where(PasswordResetToken.user_id == user_id, PasswordResetToken.used_at.is_(None))
        .values(used_at=datetime.now(UTC))
    )
    await delete_all_user_auth_sessions(db, user_id)
    await db.commit()

    background_tasks.add_task(_send_change_notice, old_email, new_email)
    notify_email_change(EmailChange(user_id=user_id, old_email=old_email, new_email=new_email))
    return new_email


async def _drop_request(db: AsyncSession, token: str) -> None:
    """Delete the request the token names in a unit of work of its own, so a refused link cannot be tried again"""
    await db.execute(delete(EmailChangeRequest).where(EmailChangeRequest.token_hash == hash_token(token)))
    await db.commit()


async def _send_change_notice(recipient: str, new_email: str) -> None:
    """Tell the old address the account's email has changed, with no link to act on"""
    try:
        await get_email_sender().send(recipient, render_email_change_notice_email(new_email))
    except Exception as error:
        # Best-effort after the response, and the change is already saved. Only the class is logged, since
        # the mail library's error text can quote an address
        logger.warning("Email change notice failed to send: %s", type(error).__name__)


async def delete_expired_email_change_requests(db: AsyncSession) -> None:
    """Delete email change requests whose link has expired, so a typed address is stored only until the next cleanup after its expiry

    Args:
        db: Active database session
    """
    # A request another flow holds is skipped, since that flow is deleting or replacing it. A server start
    # ending the sessions of several accounts holds several, so waiting on one could deadlock with it
    expired_ids = select(EmailChangeRequest.id).where(EmailChangeRequest.expires_at < datetime.now(UTC)).with_for_update(skip_locked=True)
    await db.execute(delete(EmailChangeRequest).where(EmailChangeRequest.id.in_(expired_ids)))


async def delete_stale_email_change_request_records(db: AsyncSession) -> None:
    """Delete email change request records older than the 30 days the longest cap counts over

    Args:
        db: Active database session
    """
    await db.execute(delete(EmailChangeRequestRecord).where(EmailChangeRequestRecord.created_at < datetime.now(UTC) - _MONTHLY_WINDOW))
