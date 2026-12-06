"""What the two-factor rule stops in the bank sync worker: a scan queues nothing for an owner without it, and a queued job ends

An owner below the rule is paused, not failed, so no link records a failed attempt and nobody is
emailed. The worker reads whether single sign-on still signs in from the database alone, since its
process never registers the server's sign-in providers
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.encryption import encrypt
from app.models.auth import PasswordCredential, TotpCredential
from app.models.bank_connection import BankConnection
from app.models.bank_sync_job import BankSyncJob, BankSyncJobKind, BankSyncJobStatus
from app.models.oidc import OidcIdentity, OidcProvider
from app.services.bank_sync.worker import enqueue_due_work, run_jobs
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _seed_job
from tests.routes.support.oidc_helpers import empty_sign_in_registry  # noqa: F401  (every test here runs with no provider registered, as the worker does)
from tests.services.bank_sync.fake_provider import FakeProviderAdapter, _returned
from tests.services.bank_sync.support import _CREDENTIAL, _link

pytestmark = pytest.mark.usefixtures("worker_sessions", "two_factor_rule")


async def _make_due(connections: list[BankConnection], now: datetime) -> None:
    """List the connections a day ago and make them due their scheduled sync five minutes ago"""
    async with TestSession() as session:
        await session.execute(
            update(BankConnection)
            .where(BankConnection.id.in_([connection.id for connection in connections]))
            .values(discovered_at=now - timedelta(days=1), next_sync_at=now - timedelta(minutes=5))
        )
        await session.commit()


async def _connections_with_jobs() -> set:
    async with TestSession() as session:
        return set(await session.scalars(select(BankSyncJob.connection_id)))


async def _add_authenticator(owner_id: uuid.UUID) -> None:
    now = datetime.now(UTC)
    async with TestSession() as session:
        session.add(TotpCredential(user_id=owner_id, secret_encrypted="s", created_at=now, confirmed_at=now))
        await session.commit()


async def _link_single_sign_on(owner_id: uuid.UUID, slug: str, *, enabled: bool = True) -> None:
    """Link the owner to a provider whose row is stored but which this process never registers, as in the worker"""
    async with TestSession() as session:
        provider = OidcProvider(
            slug=slug,
            display_name=slug,
            issuer=f"https://{slug}.test",
            client_id="client-123",
            client_secret_encrypted=encrypt("secret-abc"),
            scopes="openid email profile",
            enabled=enabled,
        )
        session.add(provider)
        await session.flush()
        session.add(
            OidcIdentity(
                user_id=owner_id, provider_id=provider.id, issuer=provider.issuer, subject=f"subject-{slug}", email=f"{slug}@example.com"
            )
        )
        await session.commit()


async def _add_password(owner_id: uuid.UUID) -> None:
    async with TestSession() as session:
        session.add(PasswordCredential(user_id=owner_id, password_hash="hash", password_algo="argon2id"))
        await session.commit()


async def test_enqueue_due_work_queues_only_owners_with_a_second_factor_or_single_sign_on_as_the_only_way_in(connections, frozen_now):
    """Of four owners due a sync, the first two are queued and the last two are paused

    The first has an authenticator, and the second signs in only through a provider the worker never
    registered. The third's provider was turned off, and the fourth has a password beside single sign-on
    """
    await _make_due(connections, frozen_now)
    await _add_authenticator(connections[0].owner_id)
    await _link_single_sign_on(connections[1].owner_id, "working-idp")
    await _link_single_sign_on(connections[2].owner_id, "removed-idp", enabled=False)
    await _link_single_sign_on(connections[3].owner_id, "password-idp")
    await _add_password(connections[3].owner_id)

    await enqueue_due_work()

    assert await _connections_with_jobs() == {connections[0].id, connections[1].id}


async def test_run_jobs_ends_a_queued_job_of_an_owner_without_two_factor_sign_in_without_failing_it(
    connection, connections, fake_provider: FakeProviderAdapter, sent_action_emails
):
    """A job queued before the pause ends as finished with no error, fetches nothing and emails nobody, and the other owner's job runs

    Both connections hold a working credential and a linked bank account, so only the rule tells them apart
    """
    async with TestSession() as session:
        await session.execute(
            update(BankConnection).where(BankConnection.id == connections[1].id).values(credential_encrypted=encrypt(_CREDENTIAL))
        )
        await session.commit()
    await _link(connection, "ACT-allowed", importing=False)
    await _link(connections[1], "ACT-paused", importing=False)
    await _add_authenticator(connection.owner_id)
    fake_provider.outcomes = [_returned("ACT-allowed")]
    allowed = await _seed_job(connection, BankSyncJobKind.MANUAL)
    paused = await _seed_job(connections[1], BankSyncJobKind.MANUAL)

    assert await run_jobs(10) == 2

    async with TestSession() as session:
        stored = await session.get_one(BankSyncJob, paused.id)
        other = await session.get_one(BankSyncJob, allowed.id)
    assert (stored.status, stored.last_error_kind) == (BankSyncJobStatus.SUCCEEDED, None)
    assert other.status == BankSyncJobStatus.SUCCEEDED
    assert [call.account_ids for call in fake_provider.fetches] == [("ACT-allowed",)], "only the owner with an authenticator fetches"
    assert sent_action_emails == []


async def test_enqueue_due_work_pauses_an_owner_whose_provider_moved_to_a_new_issuer(connections, frozen_now):
    """A link made under the provider's old issuer can't sign in any more, so it no longer stands in for a second factor"""
    await _make_due(connections[:2], frozen_now)
    await _link_single_sign_on(connections[0].owner_id, "moved-idp")
    await _link_single_sign_on(connections[1].owner_id, "staying-idp")
    async with TestSession() as session:
        await session.execute(update(OidcProvider).where(OidcProvider.slug == "moved-idp").values(issuer="https://moved-idp.example"))
        await session.commit()

    await enqueue_due_work()

    # The owner whose provider stayed put is queued, so both connections were due
    assert await _connections_with_jobs() == {connections[1].id}
