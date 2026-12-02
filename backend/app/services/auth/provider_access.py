"""Asking a session's sign-in provider, about once a day as the session renews, whether the person still has access"""

import asyncio
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.oidc import SignInProvider
from app.encryption import decrypt, encrypt
from app.models.auth_session import AuthSession
from app.models.oidc import OidcIdentity, OidcProvider
from app.services.auth.oidc_client import ProviderGrantAnswer, ProviderGrantCheck, check_provider_grant, get_provider_metadata
from app.services.auth.oidc_providers import client_secret_for
from app.services.auth.sessions import is_session_live
from app.services.auth.sign_in_providers import definition_for, identity_can_sign_in

logger = logging.getLogger(__name__)

# How long a provider's confirmation lasts before a renewal asks again. Renewals come every few minutes of
# use, so a day keeps the provider asked about once a day per session while a withdrawn person is signed
# out within a day of their next visit
PROVIDER_ACCESS_CHECK_INTERVAL = timedelta(days=1)

# The longest a renewal waits for the provider before treating it as unreachable. Under the web app's
# 3 second hold between one page's renewal and another's and the 5 second grace a rotated refresh token
# keeps, so a slow provider never holds a renewal long enough for another page's renewal to sign the
# browser out
PROVIDER_ACCESS_CHECK_TIMEOUT_SECONDS = 2.0


@dataclass(frozen=True)
class _ClaimedCheck:
    """What asking the provider needs, read while the session row was held so nothing is loaded afterwards"""

    provider: OidcProvider
    definition: SignInProvider
    identity_id: uuid.UUID
    refresh_token: str = field(repr=False)
    previous_checked_at: datetime
    claimed_at: datetime


@dataclass(frozen=True)
class WithdrawnAccess:
    """A provider's refusal of a person's access, naming the provider and the linked sign-in it withdrew"""

    provider_name: str
    identity_id: uuid.UUID


async def find_provider_that_withdrew_access(db: AsyncSession, session_id: uuid.UUID, user_id: uuid.UUID) -> WithdrawnAccess | None:
    """Ask a session's provider whether the person still has access, when the check is due

    The check is due only for a live session signed in through a linked sign-in that can still sign in, whose
    provider checks access daily, and whose last confirmation is a day old. It is claimed by moving the
    confirmation time to now and committing, so two renewals at once ask once. The provider is asked with no
    transaction open and nothing locked. A provider that can't be asked, or answers anything but a refusal of
    the grant, leaves the person signed in and the check due at the next renewal

    Args:
        db: Active database session, acting as the user, with no transaction open
        session_id: Session being renewed
        user_id: User who owns the session

    Returns:
        The provider that withdrew the person's access and the link it withdrew, or None when it hasn't or wasn't
        asked. The caller ends the session
    """
    claimed = await _claim_due_check(db, session_id, user_id)
    if claimed is None:
        return None

    try:
        async with asyncio.timeout(PROVIDER_ACCESS_CHECK_TIMEOUT_SECONDS):
            metadata = await get_provider_metadata(claimed.definition.issuer)
            client_secret = await client_secret_for(claimed.provider, claimed.definition)
            check = await check_provider_grant(metadata, claimed.definition.client_id, client_secret, claimed.refresh_token)
    except TimeoutError:
        logger.warning("Sign-in provider %r took too long to answer a sign-in check", claimed.definition.slug)
        check = ProviderGrantCheck(ProviderGrantAnswer.UNKNOWN)
    except HTTPException:
        # Discovery and the client secret refuse with the error a sign-in would show, and here they only mean
        # the provider can't be asked now
        check = ProviderGrantCheck(ProviderGrantAnswer.UNKNOWN)

    if check.answer == ProviderGrantAnswer.WITHDRAWN:
        return WithdrawnAccess(provider_name=claimed.definition.display_name, identity_id=claimed.identity_id)

    if check.answer == ProviderGrantAnswer.UNKNOWN:
        # Put back only the claim this renewal made, so the next renewal asks again
        statement = (
            update(AuthSession)
            .where(AuthSession.id == session_id, AuthSession.provider_checked_at == claimed.claimed_at)
            .values(provider_checked_at=claimed.previous_checked_at)
        )
    elif check.rotated_refresh_token is not None:
        statement = update(AuthSession).where(AuthSession.id == session_id).values(provider_refresh_token=encrypt(check.rotated_refresh_token))
    else:
        return None
    await db.execute(statement)
    await db.commit()
    return None


async def _claim_due_check(db: AsyncSession, session_id: uuid.UUID, user_id: uuid.UUID) -> _ClaimedCheck | None:
    """Take the session's daily check when it is due, committing the claim, or return None and hold nothing"""
    claimed_at = datetime.now(UTC)
    row = (
        await db.execute(
            select(AuthSession.provider_refresh_token, AuthSession.provider_checked_at, AuthSession.oidc_identity_id, OidcProvider)
            .join(OidcIdentity, AuthSession.oidc_identity_id == OidcIdentity.id)
            .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
            .where(
                AuthSession.id == session_id,
                AuthSession.user_id == user_id,
                is_session_live(),
                identity_can_sign_in(),
                AuthSession.provider_refresh_token.is_not(None),
                AuthSession.provider_checked_at <= claimed_at - PROVIDER_ACCESS_CHECK_INTERVAL,
            )
            .with_for_update(of=AuthSession)
        )
    ).one_or_none()
    definition = definition_for(row.OidcProvider) if row is not None else None
    if row is None or definition is None or not definition.checks_access_daily:
        await db.commit()
        return None

    # Kept loaded past the commit, since the client secret is read from it while no transaction is open
    db.expunge(row.OidcProvider)
    claimed = _ClaimedCheck(
        provider=row.OidcProvider,
        definition=definition,
        identity_id=row.oidc_identity_id,
        refresh_token=decrypt(row.provider_refresh_token),
        previous_checked_at=row.provider_checked_at,
        claimed_at=claimed_at,
    )
    await db.execute(update(AuthSession).where(AuthSession.id == session_id).values(provider_checked_at=claimed_at))
    await db.commit()
    return claimed
