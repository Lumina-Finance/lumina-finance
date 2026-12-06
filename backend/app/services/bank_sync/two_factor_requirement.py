"""Whether an account is protected well enough to use bank sync

Bank sync holds a credential that reads a person's bank accounts, so a password alone must never reach
it. An account may use bank sync while it has a confirmed authenticator or passkey, or while single
sign-on is its only way in. Recovery codes don't count, since signing in with one wipes every second
factor. The answer is worked out from the account each time and never stored, so a change the app
can't refuse, such as a sign-in provider withdrawing access or a password reset, pauses bank sync by
itself until a second factor is confirmed
"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.auth import PasswordCredential, TotpCredential, WebauthnCredential
from app.models.bank_connection import BankConnection
from app.models.oidc import OidcIdentity, OidcProvider

# Whether a link was made under the issuer its provider has now, the only kind that can sign in. It
# repeats the sign-in providers module's condition, since the worker may not import the auth services,
# which load the token signing keys its container is never given
_IS_UNDER_CURRENT_ISSUER = OidcIdentity.issuer == OidcProvider.issuer

# Why a bank sync request is refused, shown greyed out on every bank sync control
BANK_SYNC_NEEDS_TWO_FACTOR_DETAIL = "Please set up two-factor sign-in to use bank sync"

# Why turning off the authenticator is refused while bank connections rely on it. An account holds one
# authenticator at most, so only a passkey can take its place
TOTP_REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL = (
    "Bank sync needs two-factor sign-in. Please add a passkey, or disconnect your bank connections, before turning off your authenticator app"
)

# Why removing a passkey is refused while bank connections rely on it
REMOVAL_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL = (
    "Bank sync needs two-factor sign-in. Please add another authenticator app or passkey, or disconnect your bank connections, "
    "before removing this one"
)

# Why unlinking single sign-on is refused while bank connections rely on it
UNLINK_LEAVES_BANK_SYNC_UNPROTECTED_DETAIL = (
    "Bank sync needs two-factor sign-in. Please add an authenticator app or passkey before unlinking this sign-in"
)


async def meets_bank_sync_bar(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    without_totp: bool = False,
    without_passkey_id: uuid.UUID | None = None,
) -> bool:
    """Return whether the account may use bank sync, optionally as if one second factor were already gone

    Whether a single sign-on link can sign in is read from the database alone, since the scheduled sync
    runs without the server's list of sign-in providers. A provider the server stops offering is
    disabled in the database at startup, so it stops counting here too

    Args:
        db: Active database session, acting as the user or as the scheduled sync
        user_id: Account to check
        without_totp: Leave the authenticator out, as removing it would
        without_passkey_id: Leave this passkey out, as removing it would

    Returns:
        Whether the account has a second factor, or single sign-on as its only way in
    """
    if not without_totp:
        totp = await db.get(TotpCredential, user_id)
        if totp is not None and totp.confirmed_at is not None:
            return True

    passkey_query = select(WebauthnCredential.id).where(WebauthnCredential.user_id == user_id, WebauthnCredential.confirmed_at.is_not(None))
    if without_passkey_id is not None:
        passkey_query = passkey_query.where(WebauthnCredential.id != without_passkey_id)
    if await db.scalar(select(exists(passkey_query))):
        return True

    # A password next to single sign-on is a way in that skips the provider, so it ends the exemption
    if await db.scalar(select(exists().where(PasswordCredential.user_id == user_id))):
        return False

    identity_query = (
        select(OidcIdentity.id)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(OidcIdentity.user_id == user_id, _IS_UNDER_CURRENT_ISSUER, OidcProvider.enabled)
    )
    return bool(await db.scalar(select(exists(identity_query))))


async def has_bank_connections(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Return whether the account holds any bank connection, and with it a bank credential"""
    return bool(await db.scalar(select(exists().where(BankConnection.owner_id == user_id))))


async def refuse_leaving_bank_sync_unprotected(
    db: AsyncSession,
    user_id: uuid.UUID,
    detail: str,
    *,
    without_totp: bool = False,
    without_passkey_id: uuid.UUID | None = None,
) -> None:
    """Refuse a change that would leave an account's bank connections without two-factor sign-in

    An account whose bank sync is already paused is refused too, so unlinking single sign-on from an
    account that has since set a password still waits for a second factor, as the paused notice asks.
    Unlinking needs no link left out: a password-less account keeps a link to sign in with, and an
    account with a password already falls short of the bar

    Raises:
        HTTPException 409: The account has bank connections and wouldn't meet the bar after the change
    """
    if not await has_bank_connections(db, user_id):
        return
    if not await meets_bank_sync_bar(db, user_id, without_totp=without_totp, without_passkey_id=without_passkey_id):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)
