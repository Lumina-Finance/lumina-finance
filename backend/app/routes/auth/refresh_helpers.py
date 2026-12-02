"""Auth refresh route helpers"""

import uuid
from dataclasses import dataclass
from typing import NoReturn

import jwt
from fastapi import BackgroundTasks, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import current_user_id_ctx
from app.models.base import AuthTokenKind
from app.routes.auth.cookie_helpers import build_cookie_removal_header, clear_refresh_cookie
from app.routes.auth.token_helpers import (
    decode_refresh_token,
    get_active_session_by_id,
    get_active_token_by_jti,
    get_token_by_jti,
    get_user_by_id,
    issue_and_store_tokens,
)
from app.schemas.auth import AuthResponse
from app.services.auth.oidc_login import remove_withdrawn_link
from app.services.auth.provider_access import find_provider_that_withdrew_access
from app.services.auth.sessions import stop_session_renewing
from app.services.profile_deletion import request_profile_deletion
from app.sign_in_check_hook import find_sign_in_refusal

# Shown on the sign-in screen once a provider's daily check finds the person's access withdrawn
PROVIDER_WITHDREW_ACCESS_DETAIL = "You've been signed out. {provider} no longer gives you access to this account"


@dataclass(frozen=True)
class _RefreshTokenClaims:
    """Parsed claims required to refresh an auth session"""

    token_id: uuid.UUID
    session_id: uuid.UUID
    user_id: uuid.UUID


async def refresh_auth_tokens(
    db: AsyncSession,
    request: Request,
    response: Response,
    refresh_token: str | None,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
    *,
    from_body: bool = False,
) -> AuthResponse:
    """Exchange a valid refresh token for a new token pair

    A token presented in the body is answered in the body and a cookie token with a cookie, whatever
    the headers say, so a browser's cookie session can never be turned into a token script can read

    Args:
        db: Active database session
        request: FastAPI request object
        response: FastAPI response object for setting the new refresh cookie
        refresh_token: Refresh token from the body, or else from the cookie
        background_tasks: Runs a deletion this renewal starts, or the email of its date, once the answer is out
        session_factory: Opens the sessions that deletion runs in
        from_body: Whether the token came from a native app's request body

    Returns:
        Auth response with user info and a new access token

    Raises:
        HTTPException: Refresh token is missing, invalid, expired, or inactive, or 403 when the
            sign-in check refused the account or the provider withdrew access
    """
    if not from_body:
        return await _refresh(db, request, response, refresh_token, background_tasks, session_factory, refresh_in_body=False)

    try:
        return await _refresh(db, request, response, refresh_token, background_tasks, session_factory, refresh_in_body=True)
    except HTTPException as exc:
        # A body token failing says nothing about any cookie the same client holds, so the error
        # leaves that cookie alone
        if exc.headers:
            exc.headers = {name: value for name, value in exc.headers.items() if name != "set-cookie"} or None
        raise


async def _refresh(
    db: AsyncSession,
    request: Request,
    response: Response,
    refresh_token: str | None,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
    *,
    refresh_in_body: bool,
) -> AuthResponse:
    """Verify a refresh token and rotate its session's tokens, delivered the way the caller asked"""
    if not refresh_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing refresh token")

    claims = _get_refresh_token_claims(request, refresh_token)

    # Stamp the identity from the signature-verified token before any query opens the
    # transaction the row-level security policies read
    current_user_id_ctx.set(claims.user_id)

    # Asked before any query, so the session row the allowlist check locks is never held while the
    # check waits
    refusal = await find_sign_in_refusal(claims.user_id)
    if refusal is not None:
        await _refuse_renewal(db, request, claims, refusal.reason)

    # Also asked before the session lock, since it may wait on the provider. Only a provider's clear refusal
    # ends the session, and one that can't be asked leaves the person signed in
    withdrawn = await find_provider_that_withdrew_access(db, claims.session_id, claims.user_id)
    if withdrawn is not None:
        if not await remove_withdrawn_link(db, claims.user_id, withdrawn.identity_id):
            await _delete_profile_left_without_access(db, claims.user_id, background_tasks, session_factory)
        await _refuse_renewal(db, request, claims, PROVIDER_WITHDREW_ACCESS_DETAIL.format(provider=withdrawn.provider_name))

    await _verify_refresh_token_allowlist(db, request, claims)

    user = await get_user_by_id(db, claims.user_id)
    if not user:
        _raise_refresh_token_error(request, "User not found")

    auth_response = await issue_and_store_tokens(
        db,
        request,
        response,
        user,
        session_id=claims.session_id,
        refresh_in_body=refresh_in_body,
    )
    return auth_response


async def _delete_profile_left_without_access(
    db: AsyncSession,
    user_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Hand a profile whose only way in was the withdrawn provider to the same deletion its owner's Delete profile starts

    It waits the time set for every deletion, none by default, and its owner is emailed as for their own
    request. A profile already marked keeps its due time, so a second withdrawal never pushes it back
    """
    user = await get_user_by_id(db, user_id)
    if user is None or user.deletion_requested_at is not None:
        return
    await request_profile_deletion(db, user, background_tasks, session_factory)


async def _refuse_renewal(db: AsyncSession, request: Request, claims: _RefreshTokenClaims, reason: str) -> NoReturn:
    """Stop the session renewing and answer with the reason, removing the refresh cookie

    The access token already issued works until it runs out. It is 403, never 401, so the web app shows
    the sentence rather than signing out without one
    """
    await stop_session_renewing(db, claims.session_id, claims.user_id)
    await db.commit()
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=reason,
        headers={"set-cookie": build_cookie_removal_header(request, clear_refresh_cookie)},
    )


def _get_refresh_token_claims(request: Request, refresh_token: str) -> _RefreshTokenClaims:
    """Return parsed refresh-token claims or raise a refresh auth error

    Args:
        request: FastAPI request object, read for the name of the cookie an error removes
        refresh_token: Encoded refresh token from the cookie

    Returns:
        Parsed refresh token identifiers
    """
    try:
        payload = decode_refresh_token(refresh_token)
    except jwt.PyJWTError:
        _raise_refresh_token_error(request, "Invalid or expired refresh token")

    jti = payload.get("jti")
    sid = payload.get("sid")
    user_id = payload.get("sub")
    if not jti or not sid or not user_id:
        _raise_refresh_token_error(request, "Invalid token")

    try:
        token_id = uuid.UUID(str(jti))
        session_id = uuid.UUID(str(sid))
        user_uuid = uuid.UUID(str(user_id))
    except ValueError:
        _raise_refresh_token_error(request, "Invalid token")

    claims = _RefreshTokenClaims(token_id=token_id, session_id=session_id, user_id=user_uuid)
    return claims


async def _verify_refresh_token_allowlist(
    db: AsyncSession,
    request: Request,
    claims: _RefreshTokenClaims,
) -> None:
    """Verify that the refresh token and session are still allowlisted

    Args:
        db: Active database session
        request: FastAPI request object, read for the name of the cookie an error removes
        claims: Parsed refresh token identifiers

    Returns:
        None
    """
    token = await get_token_by_jti(db, claims.token_id, claims.user_id, AuthTokenKind.REFRESH)
    if token is not None and token.session_id != claims.session_id:
        _raise_refresh_token_error(request, "Invalid token")

    auth_session = await get_active_session_by_id(db, claims.session_id, claims.user_id, lock_for_update=True)
    if not auth_session:
        _raise_refresh_token_error(request, "Session is not active")

    active = await get_active_token_by_jti(db, claims.token_id, claims.user_id, AuthTokenKind.REFRESH)
    if not active:
        await _raise_for_rotated_or_inactive_refresh_token(db, claims)
        _raise_refresh_token_error(request, "Refresh token is not active")

    if active.session_id != claims.session_id:
        _raise_refresh_token_error(request, "Invalid token")


async def _raise_for_rotated_or_inactive_refresh_token(
    db: AsyncSession,
    claims: _RefreshTokenClaims,
) -> None:
    """Raise a non-clearing conflict when a refresh token was already rotated away

    Args:
        db: Active database session
        claims: Parsed refresh token identifiers

    Returns:
        None

    Raises:
        HTTPException: Refresh token was already rotated while the session is still active
    """
    token = await get_token_by_jti(db, claims.token_id, claims.user_id, AuthTokenKind.REFRESH)
    if token is not None:
        return

    _raise_refresh_token_conflict("Refresh token was already rotated")


def _raise_refresh_token_conflict(detail: str) -> NoReturn:
    """Raise a refresh conflict without clearing the refresh cookie

    Args:
        detail: Response detail explaining why refresh did not produce a token pair

    Raises:
        HTTPException: Refresh request lost a rotation race
    """
    raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from None


def _raise_refresh_token_error(request: Request, detail: str) -> NoReturn:
    """Raise a refresh authentication error that also removes the refresh cookie

    Args:
        request: FastAPI request object, read for the name of the cookie to remove
        detail: Response detail explaining why refresh failed

    Raises:
        HTTPException: Refresh failed and the cookie should be cleared
    """
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"set-cookie": build_cookie_removal_header(request, clear_refresh_cookie)},
    ) from None
