"""The sign-in provider seeding, a start-up step

It is a point in app.extension that code outside the app can run alone. The lifespan in app.main
sets the order of every start-up step
"""

import logging

from app.database import async_session
from app.services.auth.oidc_providers import sync_oidc_providers
from app.services.auth.sign_in_providers import seal_sign_in_providers

logger = logging.getLogger(__name__)


async def sync_sign_in_providers() -> None:
    """Reconcile the sign-in provider table with the registered providers, then log which providers are on

    Runs on every boot so credential rotations and removals apply without a migration. No provider can
    be added once it has run
    """
    providers = seal_sign_in_providers()
    async with async_session() as session:
        await sync_oidc_providers(session, providers)

    if providers:
        enabled_slugs = ", ".join(provider.slug for provider in providers)
        logger.info("OIDC sign-in enabled for: %s", enabled_slugs)
    else:
        logger.info("OIDC sign-in is not configured")
