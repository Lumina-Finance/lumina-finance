"""Auth session service helpers"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, Uuid, and_, any_, bindparam, delete, or_, select, text, union, update
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func as sa_func

from app.config.jwt import SESSION_MAX_AGE_SECONDS
from app.db.rls.functions import ROTATE_SAVED_COPY_KEY
from app.encryption import encrypt
from app.models.auth import EmailChangeRequest, PasswordCredential, WebauthnCredential
from app.models.auth_session import AuthSession
from app.models.auth_token import AuthToken
from app.models.base import AuthTokenKind
from app.models.oidc import OidcIdentity, OidcProvider
from app.models.user import User, UserLastSignIn
from app.services.auth.sign_in_providers import identity_can_sign_in


@dataclass(frozen=True)
class ProviderGrant:
    """The refresh token a provider issued for a session's sign-in, and when the provider last confirmed access"""

    refresh_token: str = field(repr=False)
    checked_at: datetime


# The most rotated refresh tokens one token issue removes, so a backlog never slows a sign-in. Each
# refresh leaves one and every refresh issues tokens, so ordinary traffic clears them all as they end
GRACE_ENDED_TOKEN_DELETE_LIMIT = 100

# The most live sessions one person holds: twice a typical person's phone, tablet and browsers, with
# room for private windows, so repeated sign-ins can't pile up sessions and normal use never signs a
# device out
MAX_LIVE_SESSIONS_PER_USER = 10


def is_session_live() -> ColumnElement[bool]:
    """Return the condition a session row meets while it can still authorize requests and refreshes

    It is read from the row, never only stored in its expiry, so a session older than the maximum age
    stops working at once, including one that was already signed in when the limit began

    Returns:
        SQL condition for a session that has neither expired nor outlived the maximum age
    """
    return and_(
        AuthSession.expires_at > sa_func.now(),
        AuthSession.created_at > sa_func.now() - timedelta(seconds=SESSION_MAX_AGE_SECONDS),
    )


async def lock_user_for_session_changes(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Hold the user's row until the transaction ends, before touching their session rows or pending email change

    Every flow that adds a session, ends sessions other than the caller's own, or stores or confirms an
    email change takes this row first, here or through the saved copy key rotation's update, so two such
    flows wait for each other rather than deadlock. A sign-out ending only its own session needs no
    order, since it never waits on a lock a sign-in holds. The row is visible only once the request has
    adopted the user's identity, so a missing one fails loudly

    Args:
        db: Active database session
        user_id: User whose sessions are about to change
    """
    (await db.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))).scalar_one()


async def end_sessions_past_limit(db: AsyncSession, user_id: uuid.UUID) -> None:
    """End the sessions renewed longest ago, leaving room for one more within the limit

    Each refresh moves a session's expiry on, so the earliest expiry is the session renewed or signed
    in longest ago. Sessions no longer live aren't counted, and the scheduled cleanup removes them.
    Ending one doesn't move the saved copy key on, just as a sign-out doesn't

    Args:
        db: Active database session
        user_id: User about to start a new session
    """
    await lock_user_for_session_changes(db, user_id)
    surplus_session_ids = (
        await db.scalars(
            select(AuthSession.id)
            .where(AuthSession.user_id == user_id, is_session_live())
            .order_by(AuthSession.expires_at.desc(), AuthSession.created_at.desc(), AuthSession.id)
            .offset(MAX_LIVE_SESSIONS_PER_USER - 1)
        )
    ).all()
    if surplus_session_ids:
        # Removing the sessions cascades to their token allowlist rows
        await db.execute(delete(AuthSession).where(AuthSession.id.in_(surplus_session_ids)))


async def delete_expired_auth_sessions(db: AsyncSession) -> None:
    """Delete expired auth session allowlist rows

    Args:
        db: Active database session

    Returns:
        None
    """
    expired_session_delete_query = delete(AuthSession).where(AuthSession.expires_at < sa_func.now())

    # Keep the active-session allowlist bounded to sessions that can still authorize requests
    await db.execute(expired_session_delete_query)


async def delete_expired_auth_tokens(db: AsyncSession) -> None:
    """Delete expired auth token allowlist rows

    Args:
        db: Active database session

    Returns:
        None
    """
    expired_token_delete_query = delete(AuthToken).where(
        or_(
            AuthToken.expires_at < sa_func.now(),
            AuthToken.refresh_grace_expires_at < sa_func.now(),
        ),
    )

    # Keep the token allowlist bounded to credentials that can still authorize requests or grace refreshes
    await db.execute(expired_token_delete_query)


async def delete_grace_ended_refresh_tokens(db: AsyncSession) -> None:
    """Delete the oldest rotated refresh tokens whose grace has ended, up to a cap

    Only these rows change an answer: while one exists a late refresh with its token signs the user
    out, and once it is gone the refresh gets a conflict instead, so the newer cookie another tab holds
    keeps working. Tokens past their lifetime are left to the scheduled cleanup, since a token's own
    expiry already refuses it before its row is looked up

    Args:
        db: Active database session
    """
    # Chosen first and deleted by key, since a delete that selects its own rows with a limit and a
    # skip of locked ones can run its selection again and remove more than the cap
    grace_ended_jtis = (
        await db.scalars(
            select(AuthToken.jti)
            .where(AuthToken.refresh_grace_expires_at < sa_func.now())
            .order_by(AuthToken.refresh_grace_expires_at)
            .limit(GRACE_ENDED_TOKEN_DELETE_LIMIT)
            .with_for_update(skip_locked=True)
        )
    ).all()
    if grace_ended_jtis:
        await db.execute(delete(AuthToken).where(AuthToken.jti.in_(grace_ended_jtis)))


async def stop_session_renewing(db: AsyncSession, session_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """End a session once its access tokens run out, and refuse every refresh token it holds from now

    The access tokens already issued keep working, so a session refused at refresh ends when the
    person's current token runs out rather than in the middle of what they are doing. Its refresh rows
    stay, expired, so a later refresh with one is told the token is no longer active, never that
    another tab rotated it

    Args:
        db: Active database session, acting as the user
        session_id: Session to stop renewing
        user_id: User who owns the session
    """
    now = datetime.now(UTC)
    latest_access_expiry = (
        select(sa_func.max(AuthToken.expires_at))
        .where(AuthToken.session_id == session_id, AuthToken.token_kind == AuthTokenKind.ACCESS)
        .scalar_subquery()
    )
    await db.execute(
        update(AuthSession)
        .where(AuthSession.id == session_id, AuthSession.user_id == user_id)
        .values(expires_at=sa_func.least(AuthSession.expires_at, sa_func.coalesce(latest_access_expiry, now)))
    )
    await db.execute(
        update(AuthToken)
        .where(
            AuthToken.session_id == session_id,
            AuthToken.user_id == user_id,
            AuthToken.token_kind == AuthTokenKind.REFRESH,
            AuthToken.expires_at > now,
        )
        .values(expires_at=now)
    )


async def delete_auth_session(db: AsyncSession, session_id: uuid.UUID) -> None:
    """Delete one auth session and its allowlisted tokens

    Args:
        db: Active database session
        session_id: Session identifier to remove from the allowlist

    Returns:
        None
    """
    session_delete_query = delete(AuthSession).where(AuthSession.id == session_id)

    # Removing the session cascades to its token allowlist rows
    await db.execute(session_delete_query)


async def _end_lasting_access(db: AsyncSession, user_id: uuid.UUID) -> None:
    """End what would outlive the user's sessions, in the unit of work that ends them

    Every browser holding the old saved copy key loses its saved copy, and the link of a pending email
    change stops working, since it needs no session and would hand the account to whoever asked for it.
    The key number is read again for a user already loaded in this unit of work, so the response of the
    request ending the sessions carries the new key. An account locked out before sign-in has no loaded
    user, since the users policy hides the row until an identity is set

    Args:
        db: Active database session
        user_id: User whose sessions are ending
    """
    # The rotation's update takes the user's row, so it runs before the email change request is touched,
    # in the order a confirmation of that request takes them
    await db.execute(text(f"SELECT {ROTATE_SAVED_COPY_KEY}(:user_id)"), {"user_id": user_id})

    # An expired request is left to the scheduled cleanup, so a server start ending sessions of several
    # accounts never waits on one the cleanup is deleting while the cleanup waits on another it holds
    await db.execute(delete(EmailChangeRequest).where(EmailChangeRequest.user_id == user_id, EmailChangeRequest.expires_at > sa_func.now()))
    user = await db.get(User, user_id)
    if user is not None:
        await db.refresh(user, ["saved_copy_key_version"])


async def delete_other_user_auth_sessions(
    db: AsyncSession,
    user_id: uuid.UUID,
    keep_session_id: uuid.UUID,
) -> None:
    """Delete a user's auth sessions except the one to keep, and end their saved copies and pending email change

    Args:
        db: Active database session
        user_id: User whose other sessions are revoked
        keep_session_id: Session that stays active, normally the caller's own

    Returns:
        None
    """
    # The rotation's update takes the user's row before any session row, in the order
    # lock_user_for_session_changes describes
    await _end_lasting_access(db, user_id)

    other_sessions_delete_query = delete(AuthSession).where(
        AuthSession.user_id == user_id,
        AuthSession.id != keep_session_id,
    )

    # Removing the sessions cascades to their token allowlist rows
    await db.execute(other_sessions_delete_query)


async def end_sessions_without_a_way_in(db: AsyncSession) -> None:
    """End the live sessions whose sign-in can no longer sign in, and each account's saved copies and pending email change

    A session recorded as signed in through a linked sign-in ends once that link fails the way-in condition:
    its provider removed, switched off or under another issuer. A session from before the sign-in was
    recorded has no link to judge, so it ends only when its account has no password, no confirmed passkey
    and no linked sign-in that can sign in, since it can then only have come through a provider now gone.
    A session on an account that keeps a password or passkey is left, and lapses with its own expiry.
    A session recorded as signed in without a link is never ended here, so a passkey session stays when
    the passkey is later removed

    The key rotation runs for every account in user id order before any session is deleted, so two servers
    starting together take the users' rows in the same order and never deadlock. The caller commits. It
    runs with no request identity, so the rotation goes through the helper that works without one

    Args:
        db: Active database session
    """
    ended_through_lost_link = (
        select(AuthSession.id, AuthSession.user_id)
        .join(OidcIdentity, AuthSession.oidc_identity_id == OidcIdentity.id)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(is_session_live(), ~identity_can_sign_in())
    )
    account_has_way_in = or_(
        select(PasswordCredential.user_id).where(PasswordCredential.user_id == AuthSession.user_id).exists(),
        select(WebauthnCredential.id)
        .where(WebauthnCredential.user_id == AuthSession.user_id, WebauthnCredential.confirmed_at.is_not(None))
        .exists(),
        select(OidcIdentity.id)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(OidcIdentity.user_id == AuthSession.user_id, identity_can_sign_in())
        .exists(),
    )
    ended_without_record = select(AuthSession.id, AuthSession.user_id).where(
        AuthSession.is_sign_in_recorded.is_(False), is_session_live(), ~account_has_way_in
    )

    ended_rows = (await db.execute(union(ended_through_lost_link, ended_without_record).order_by("user_id"))).all()
    if not ended_rows:
        return
    for user_id in dict.fromkeys(row.user_id for row in ended_rows):
        await _end_lasting_access(db, user_id)

    # Exactly the sessions read above are deleted, so a session stored while the keys rotated stays and no
    # account loses a session without its key rotating. The ids go in as one array parameter, so a start
    # ending any number of sessions binds a single value. Removing the sessions cascades to their token rows
    ended_ids = bindparam("ended_ids", [row.id for row in ended_rows], type_=ARRAY(Uuid))
    await db.execute(delete(AuthSession).where(AuthSession.id == any_(ended_ids)))


async def delete_sessions_through_link(db: AsyncSession, user_id: uuid.UUID, oidc_identity_id: uuid.UUID) -> None:
    """Delete the user's sessions that signed in through one linked sign-in, and end their saved copies and pending email change

    The caller deletes the link afterwards in the same unit of work, since deleting it first clears each
    session's record of it

    Args:
        db: Active database session
        user_id: User whose sessions through the link end
        oidc_identity_id: The linked sign-in
    """
    # The rotation's update takes the user's row before any session row, in the order
    # lock_user_for_session_changes describes
    await _end_lasting_access(db, user_id)

    # Removing the sessions cascades to their token allowlist rows
    await db.execute(delete(AuthSession).where(AuthSession.user_id == user_id, AuthSession.oidc_identity_id == oidc_identity_id))


async def end_other_sessions(db: AsyncSession, user_id: uuid.UUID, current_session_id: uuid.UUID) -> None:
    """Sign a user out of every device but the one asking, as its own unit of work

    The caller authorizes the request first

    Args:
        db: Active database session
        user_id: User whose other sessions end
        current_session_id: Session that made the request and stays signed in
    """
    await delete_other_user_auth_sessions(db, user_id, current_session_id)
    await db.commit()


async def delete_all_user_auth_sessions(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Delete every auth session for a user, and end their saved copies and pending email change

    Args:
        db: Active database session
        user_id: User whose sessions are all revoked

    Returns:
        None
    """
    # The rotation's update takes the user's row before any session row, in the order
    # lock_user_for_session_changes describes. It also works before sign-in, when the
    # request has no identity yet and the row is hidden from a plain lock
    await _end_lasting_access(db, user_id)

    sessions_delete_query = delete(AuthSession).where(AuthSession.user_id == user_id)

    # Removing the sessions cascades to their token allowlist rows
    await db.execute(sessions_delete_query)


async def rotate_auth_session_tokens(
    db: AsyncSession,
    session_id: uuid.UUID,
    refresh_grace_expires_at: datetime,
) -> None:
    """Prepare a session for refresh token rotation

    Args:
        db: Active database session
        session_id: Session whose token rows should be rotated
        refresh_grace_expires_at: Grace expiry for the previous refresh token

    Returns:
        None
    """
    access_token_delete_query = delete(AuthToken).where(
        AuthToken.session_id == session_id,
        AuthToken.token_kind == AuthTokenKind.ACCESS,
    )

    # A new refresh invalidates the old access token immediately
    await db.execute(access_token_delete_query)

    previous_refresh_delete_query = delete(AuthToken).where(
        AuthToken.session_id == session_id,
        AuthToken.token_kind == AuthTokenKind.REFRESH,
        AuthToken.refresh_grace_expires_at.is_not(None),
    )

    # Only one previous refresh token is kept so reload races cannot accumulate token rows
    await db.execute(previous_refresh_delete_query)

    current_refresh_update_query = (
        update(AuthToken)
        .where(
            AuthToken.session_id == session_id,
            AuthToken.token_kind == AuthTokenKind.REFRESH,
            AuthToken.refresh_grace_expires_at.is_(None),
        )
        .values(refresh_grace_expires_at=refresh_grace_expires_at)
    )

    # The current refresh token remains usable only for the short rotation grace window
    await db.execute(current_refresh_update_query)


def create_auth_session(
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    expires_at: datetime,
    oidc_identity_id: uuid.UUID | None = None,
    is_sign_in_recorded: bool = True,
    provider_grant: ProviderGrant | None = None,
) -> AuthSession:
    """Return a new auth session allowlist row

    Args:
        user_id: User that owns the login session
        session_id: Session identifier embedded in issued tokens
        expires_at: Timestamp when the session expires
        oidc_identity_id: Linked sign-in the session signed in through, none when it came another way
        is_sign_in_recorded: Whether the session knows how it signed in
        provider_grant: The provider refresh token the session checks access with, none when it doesn't

    Returns:
        Unsaved auth session model
    """
    auth_session = AuthSession(
        id=session_id,
        user_id=user_id,
        expires_at=expires_at,
        oidc_identity_id=oidc_identity_id,
        is_sign_in_recorded=is_sign_in_recorded,
        provider_refresh_token=encrypt(provider_grant.refresh_token) if provider_grant is not None else None,
        provider_checked_at=provider_grant.checked_at if provider_grant is not None else None,
    )
    return auth_session


async def forget_provider_refresh_token(db: AsyncSession, session_id: uuid.UUID, oidc_identity_id: uuid.UUID) -> None:
    """Drop the provider refresh token a session holds, when the session signed in through the given link

    Args:
        db: Active database session, acting as the user
        session_id: Session that stays signed in
        oidc_identity_id: Link about to be removed
    """
    await db.execute(
        update(AuthSession)
        .where(AuthSession.id == session_id, AuthSession.oidc_identity_id == oidc_identity_id)
        .values(provider_refresh_token=None, provider_checked_at=None)
    )


def create_auth_token(
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    token_id: uuid.UUID,
    token_kind: AuthTokenKind,
    expires_at: datetime,
    refresh_grace_expires_at: datetime | None = None,
) -> AuthToken:
    """Return a new auth token allowlist row

    Args:
        user_id: User that owns the token
        session_id: Session identifier embedded in the token
        token_id: JWT identifier embedded in the token
        token_kind: Whether the token is an access or refresh token
        expires_at: Timestamp when the token expires
        refresh_grace_expires_at: Timestamp when previous-refresh grace expires

    Returns:
        Unsaved auth token model
    """
    auth_token = AuthToken(
        jti=token_id,
        user_id=user_id,
        session_id=session_id,
        token_kind=token_kind,
        expires_at=expires_at,
        refresh_grace_expires_at=refresh_grace_expires_at,
    )
    return auth_token


async def record_sign_in(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Store now as the user's last sign-in or session renewal

    Call it as the last write before the commit that issues the tokens, so its row is the last lock
    the transaction takes and it never waits on another lock while holding this one

    Args:
        db: Active database session, acting as the user
        user_id: User who just signed in or renewed a session
    """
    signed_in_at = datetime.now(UTC)
    statement = insert(UserLastSignIn).values(user_id=user_id, last_signed_in_at=signed_in_at)
    await db.execute(statement.on_conflict_do_update(index_elements=[UserLastSignIn.user_id], set_={"last_signed_in_at": signed_in_at}))
