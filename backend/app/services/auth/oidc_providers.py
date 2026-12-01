"""OIDC provider seeding and lookup service"""

import logging
import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.config.oidc import SignInProvider
from app.encryption import decrypt, encrypt
from app.models.oidc import OidcProvider
from app.services.auth.sessions import end_sessions_without_a_way_in
from app.services.auth.sign_in_providers import definition_for

logger = logging.getLogger(__name__)


async def sync_oidc_providers(db: AsyncSession, providers: list[SignInProvider]) -> None:
    """Reconcile the provider table with the registered providers

    Registered providers are inserted or updated in place by slug, so credential rotations apply
    on restart. A provider whose slug has no row takes over the one stored row nothing registered
    names that has its issuer, so moving between definitions of the same provider keeps its linked
    identities. Rows no longer registered are disabled rather than deleted so linked identities
    survive a temporary removal and re-enabling needs no relinking. Sessions that signed in through a link that
    can no longer sign in then end, as `end_sessions_without_a_way_in` describes

    Args:
        db: Active database session
        providers: Providers registered in this process

    Raises:
        RuntimeError: More than one stored row nothing registered names has the issuer of a provider
            that has no row, so it cannot tell which one to take over
    """
    # Load every row once so the reconcile is a single read followed by targeted writes
    result = await db.execute(select(OidcProvider))
    rows = list(result.scalars())
    row_by_slug = {row.slug: row for row in rows}
    registered_slugs = {provider.slug for provider in providers}
    unregistered = [row for row in rows if row.slug not in registered_slugs]

    for provider in providers:
        row = row_by_slug.get(provider.slug)
        if row is None:
            row = _take_over_row_with_issuer(unregistered, provider)
        if row is None:
            row = OidcProvider(slug=provider.slug)
            db.add(row)
        row.display_name = provider.display_name
        row.issuer = provider.issuer
        row.client_id = provider.client_id

        # A secret made at each request is never stored
        row.client_secret_encrypted = None if callable(provider.client_secret) else encrypt(provider.client_secret)
        row.scopes = provider.scopes
        row.enabled = True

    for row in unregistered:
        row.enabled = False

    # Providers change only here, so this is where a session whose sign-in just lost its provider ends, in the
    # same commit as the change
    await end_sessions_without_a_way_in(db)
    await db.commit()


def _take_over_row_with_issuer(unregistered: list[OidcProvider], provider: SignInProvider) -> OidcProvider | None:
    """Return the stored row nothing registered names that has the provider's issuer, renamed to the provider's slug

    Args:
        unregistered: Stored rows whose slug no registered provider has. The one taken is removed from it
        provider: Registered provider with no row of its slug

    Returns:
        The row now carrying the provider's slug, or None when no row has its issuer

    Raises:
        RuntimeError: More than one row has the issuer
    """
    matches = [row for row in unregistered if row.issuer == provider.issuer]
    if len(matches) > 1:
        slugs = ", ".join(sorted(row.slug for row in matches))
        raise RuntimeError(f"Sign-in provider {provider.slug!r} cannot take over a stored provider, since {slugs} all have its issuer")
    if not matches:
        return None
    row = matches[0]
    unregistered.remove(row)
    row.slug = provider.slug
    return row


async def client_secret_for(provider: OidcProvider, definition: SignInProvider) -> str:
    """Return the client secret to send with a token request

    A provider's secret function is called at each request, off the event loop, so a slow function
    holds nothing up

    Args:
        provider: Stored provider row
        definition: The provider's registered definition

    Returns:
        The stored secret decrypted, or what the secret function returns

    Raises:
        HTTPException: The secret function fails or returns nothing, or no secret is stored
    """
    secret = definition.client_secret
    if callable(secret):
        try:
            made = await run_in_threadpool(secret)
        except Exception as error:
            # The function is code built on the app, so anything it raises is its own. Only the slug and the
            # error's type are logged, since what it raised can quote the credentials it works from
            logger.warning("Sign-in provider %r could not make its client secret (%s)", definition.slug, type(error).__name__)
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Identity provider unavailable") from None
        if not isinstance(made, str) or not made:
            logger.warning("Sign-in provider %r made no client secret", definition.slug)
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Identity provider unavailable")
        return made

    if provider.client_secret_encrypted is None:
        logger.warning("Sign-in provider %r has no stored client secret", definition.slug)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Identity provider unavailable")
    return decrypt(provider.client_secret_encrypted)


async def list_enabled_oidc_providers(db: AsyncSession) -> list[OidcProvider]:
    """Return enabled providers this process has a definition for, oldest declaration first

    A stored row nothing registered here describes is left out, since its sign-in could not start

    Args:
        db: Active database session

    Returns:
        Enabled provider rows in a stable order
    """
    providers_query = select(OidcProvider).where(OidcProvider.enabled).order_by(OidcProvider.created_at, OidcProvider.slug)

    # List the providers whose sign-in buttons the login page offers
    result = await db.execute(providers_query)
    return [row for row in result.scalars() if definition_for(row) is not None]


async def get_enabled_oidc_provider_by_slug(db: AsyncSession, slug: str) -> OidcProvider | None:
    """Return an enabled provider by its slug

    Args:
        db: Active database session
        slug: Provider slug from the request path

    Returns:
        The enabled provider row when one matches
    """
    provider_query = select(OidcProvider).where(OidcProvider.slug == slug, OidcProvider.enabled)

    # Resolve the provider a sign-in attempt names, ignoring disabled rows
    result = await db.execute(provider_query)
    return result.scalar_one_or_none()


async def get_enabled_oidc_provider_by_id(db: AsyncSession, provider_id: uuid.UUID) -> OidcProvider | None:
    """Return an enabled provider by its identifier

    Args:
        db: Active database session
        provider_id: Provider identifier stored on a pending authorization request

    Returns:
        The enabled provider row when one matches
    """
    provider_query = select(OidcProvider).where(OidcProvider.id == provider_id, OidcProvider.enabled)

    # Resolve the provider a callback belongs to, refusing one disabled mid-flight
    result = await db.execute(provider_query)
    return result.scalar_one_or_none()
