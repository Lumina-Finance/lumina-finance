"""Bank sync needs two-factor sign-in: an authenticator or a passkey, or single sign-on as the account's only way in

Every bank sync request asks the same rule, so a new connection and Sync now stand for the rest. A
removal that would leave bank connections without two-factor sign-in is refused, before the step-up
where the service asks it, and an account that falls below the rule some other way is paused until a
second factor is confirmed
"""

import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

import pyotp
import pytest
from sqlalchemy import delete, select, update

from app.allowance_hook import AllowanceKind
from app.models.auth import PasswordCredential, TotpCredential, WebauthnCredential
from app.models.oidc import OidcIdentity, OidcProvider
from app.services.auth.recovery_codes import generate_recovery_codes
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _fresh_totp_code, _link_sign_in_providers
from tests.routes.support.allowance_helpers import install_check
from tests.routes.support.authorization_helpers import (
    _commit_rejected_connection,
    _finish,
    _start,
    _started_state,
    _stored_authorizations,
)
from tests.routes.support.bank_sync_helpers import (
    BANK_ACCOUNT_ID,
    _commit_link,
    _commit_listed_connection,
    _link,
    _new_account,
    _queued_jobs,
    _sign_up,
    _stored_connections,
)
from tests.routes.support.oidc_helpers import empty_sign_in_registry  # noqa: F401  (a fixture every test here runs under, so linked providers don't outlive it)
from tests.routes.support.passkey_helpers import _seed_passkey
from tests.services.bank_sync.authorizing_provider import AuthorizingProviderAdapter
from tests.services.bank_sync.fake_provider import ACCESS_KEY, FakeProviderAdapter, _returned

pytestmark = pytest.mark.usefixtures("two_factor_rule")

_PASSWORD = SIGNUP_PAYLOAD["password"]
_NEEDS_TWO_FACTOR = "Please set up two-factor sign-in to use bank sync"
_TOTP_REMOVAL_REFUSED = (
    "Bank sync needs two-factor sign-in. Please add a passkey, or disconnect your bank connections, before turning off your authenticator app"
)
_REMOVAL_REFUSED = (
    "Bank sync needs two-factor sign-in. Please add another authenticator app or passkey, or disconnect your bank connections, "
    "before removing this one"
)
_UNLINK_REFUSED = "Bank sync needs two-factor sign-in. Please add an authenticator app or passkey before unlinking this sign-in"

# A credential the fake provider can claim
_CREDENTIAL = "fake-access-key"


async def _add_authenticator(user_id: uuid.UUID, *, confirmed: bool = True) -> None:
    """Commit an authenticator, confirmed or still being set up"""
    now = datetime.now(UTC)
    async with TestSession() as session:
        session.add(TotpCredential(user_id=user_id, secret_encrypted="s", created_at=now, confirmed_at=now if confirmed else None))
        await session.commit()


async def _add_staged_passkey(user_id: uuid.UUID) -> None:
    """Commit a passkey still waiting for its recovery codes to be acknowledged"""
    async with TestSession() as session:
        session.add(WebauthnCredential(user_id=user_id, credential_id=b"staged", public_key=b"public-key-bytes", sign_count=0, name="Staged"))
        await session.commit()


async def _add_recovery_codes(user_id: uuid.UUID) -> None:
    """Commit an active batch of recovery codes and nothing else"""
    async with TestSession() as session:
        await generate_recovery_codes(session, user_id, pending=False)
        await session.commit()


async def _drop_password(user_id: uuid.UUID) -> None:
    """Remove the account's password, as an account made through single sign-on has none"""
    async with TestSession() as session:
        await session.execute(delete(PasswordCredential).where(PasswordCredential.user_id == user_id))
        await session.commit()


async def _single_sign_on_and_password(user_id: uuid.UUID) -> None:
    await _link_sign_in_providers(user_id, 1)


async def _single_sign_on_only(user_id: uuid.UUID) -> None:
    await _link_sign_in_providers(user_id, 1)
    await _drop_password(user_id)


async def _single_sign_on_through_a_disabled_provider(user_id: uuid.UUID) -> None:
    await _single_sign_on_only(user_id)
    async with TestSession() as session:
        await session.execute(update(OidcProvider).values(enabled=False))
        await session.commit()


async def _confirmed_passkey(user_id: uuid.UUID) -> None:
    await _seed_passkey(str(user_id), b"confirmed")


async def _nothing(_user_id: uuid.UUID) -> None:
    return None


async def _staged_authenticator(user_id: uuid.UUID) -> None:
    await _add_authenticator(user_id, confirmed=False)


async def _claim(client, headers):
    """Add a connection with the fake provider's credential"""
    return await client.post("/bank-sync/connections", json={"provider": "fake", "credentials": {ACCESS_KEY: _CREDENTIAL}}, headers=headers)


async def _two_factor_required(client, headers) -> bool:
    return (await client.get("/bank-sync/providers", headers=headers)).json()["two_factor_required"]


async def _identity_ids(user_id: uuid.UUID) -> list[uuid.UUID]:
    async with TestSession() as session:
        return list(await session.scalars(select(OidcIdentity.id).where(OidcIdentity.user_id == user_id)))


async def _totp_enabled(user_id: uuid.UUID) -> bool:
    async with TestSession() as session:
        credential = await session.get(TotpCredential, user_id)
        return credential is not None and credential.confirmed_at is not None


async def _turn_on_authenticator(client, headers) -> str:
    """Set up an authenticator through Security, as a person does, and return its secret"""
    secret = (await client.post("/auth/2fa/setup", headers=headers, json={"step_up": {"password": _PASSWORD}})).json()["secret"]
    confirmed = await client.post("/auth/2fa/confirm", headers=headers, json={"code": pyotp.TOTP(secret).now()})
    assert confirmed.status_code == 200, confirmed.text
    completed = await client.post("/auth/2fa/complete", headers=headers)
    assert completed.status_code == 204, completed.text
    return secret


async def _single_sign_on_under_a_former_issuer(user_id: uuid.UUID) -> None:
    """Link through a provider that has since moved to a new issuer, so the old link no longer signs in"""
    await _single_sign_on_only(user_id)
    async with TestSession() as session:
        await session.execute(update(OidcProvider).values(issuer="https://moved-idp.test"))
        await session.commit()


@pytest.mark.parametrize(
    "arrange",
    [
        pytest.param(_add_authenticator, id="authenticator"),
        pytest.param(_confirmed_passkey, id="passkey"),
        pytest.param(_single_sign_on_only, id="single-sign-on-only"),
    ],
)
async def test_a_new_connection_is_allowed_with_a_second_factor_or_single_sign_on_as_the_only_way_in(
    client, fake_provider: FakeProviderAdapter, arrange: Callable[[uuid.UUID], Awaitable[None]]
):
    """The provider list doesn't ask for two-factor sign-in, and the connection is stored"""
    fake_provider.claimable[_CREDENTIAL] = "fake-stored-access"
    fake_provider.outcomes = [_returned("ACT-1")]
    headers, user_id = await _sign_up(client)
    await arrange(user_id)

    response = await _claim(client, headers)

    assert response.status_code == 201, response.text
    assert await _two_factor_required(client, headers) is False


@pytest.mark.parametrize(
    "arrange",
    [
        pytest.param(_nothing, id="password-only"),
        pytest.param(_single_sign_on_and_password, id="single-sign-on-and-password"),
        pytest.param(_add_recovery_codes, id="recovery-codes-only"),
        pytest.param(_staged_authenticator, id="authenticator-being-set-up"),
        pytest.param(_add_staged_passkey, id="passkey-being-set-up"),
        pytest.param(_single_sign_on_through_a_disabled_provider, id="single-sign-on-through-a-disabled-provider"),
        pytest.param(_single_sign_on_under_a_former_issuer, id="single-sign-on-under-a-former-issuer"),
    ],
)
async def test_a_new_connection_is_refused_without_a_second_factor_or_single_sign_on_as_the_only_way_in(
    client, fake_provider: FakeProviderAdapter, arrange: Callable[[uuid.UUID], Awaitable[None]]
):
    """A refused account stores no connection and spends no credential, and the provider list says two-factor sign-in is needed"""
    fake_provider.claimable[_CREDENTIAL] = "fake-stored-access"
    headers, user_id = await _sign_up(client)
    await arrange(user_id)

    response = await _claim(client, headers)

    assert (response.status_code, response.json()["detail"]) == (403, _NEEDS_TWO_FACTOR)
    assert await _two_factor_required(client, headers) is True
    assert await _stored_connections() == []
    assert fake_provider.claimable == {_CREDENTIAL: "fake-stored-access"}, "the credential was claimed before the refusal"


async def _start_sign_in(client, headers, user_id, account_id, connection):
    return await _start(client, headers)


async def _reconnect_by_sign_in(client, headers, user_id, account_id, connection):
    rejected = await _commit_rejected_connection(user_id)
    return await _start(client, headers, connection_id=str(rejected.id))


async def _reconnect_by_credential(client, headers, user_id, account_id, connection):
    return await client.post(
        f"/bank-sync/connections/{connection.id}/reconnect", json={"credentials": {ACCESS_KEY: _CREDENTIAL}}, headers=headers
    )


async def _list_bank_accounts(client, headers, user_id, account_id, connection):
    return await client.get(f"/bank-sync/connections/{connection.id}/accounts", params={"for_account_id": account_id}, headers=headers)


async def _link_account(client, headers, user_id, account_id, connection):
    return await _link(client, headers, account_id, connection.id)


async def _read_import_range(client, headers, user_id, account_id, connection):
    return await client.get(f"/accounts/{account_id}/bank-link/import-range", params={"provider": "fake"}, headers=headers)


async def _import_a_date_range(client, headers, user_id, account_id, connection):
    await _commit_link(account_id, connection, importing=False)
    return await client.post(
        f"/accounts/{account_id}/bank-link/range-import", json={"first_day": "2026-03-01", "last_day": "2026-03-31"}, headers=headers
    )


async def _list_accounts_to_set_up(client, headers, user_id, account_id, connection):
    return await client.get(f"/bank-sync/connections/{connection.id}/setup", headers=headers)


async def _set_up_accounts(client, headers, user_id, account_id, connection):
    row = {"external_account_id": BANK_ACCOUNT_ID, "account_id": account_id}
    return await client.post(
        f"/bank-sync/connections/{connection.id}/setup", json={"start_date": "2026-09-01", "accounts": [row]}, headers=headers
    )


@pytest.mark.parametrize(
    "request_it",
    [
        pytest.param(_start_sign_in, id="start-a-bank-sign-in"),
        pytest.param(_reconnect_by_sign_in, id="reconnect-by-bank-sign-in"),
        pytest.param(_reconnect_by_credential, id="reconnect-by-credential"),
        pytest.param(_list_bank_accounts, id="list-bank-accounts-to-link"),
        pytest.param(_link_account, id="link-an-account"),
        pytest.param(_read_import_range, id="read-where-an-import-may-start"),
        pytest.param(_import_a_date_range, id="import-a-date-range"),
        pytest.param(_list_accounts_to_set_up, id="list-accounts-to-set-up"),
        pytest.param(_set_up_accounts, id="set-up-accounts"),
    ],
)
@pytest.mark.usefixtures("authorizing_provider")
async def test_every_bank_sync_request_of_a_password_only_account_is_refused_and_queues_nothing(client, request_it):
    """Each route that connects, links or imports asks the rule, not only adding a connection and Sync now"""
    headers, user_id = await _sign_up(client)
    account_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id)

    refused = await request_it(client, headers, user_id, account_id, connection)

    assert (refused.status_code, refused.json()["detail"]) == (403, _NEEDS_TWO_FACTOR)
    assert await _queued_jobs() == []
    assert await _stored_authorizations() == []


async def test_finishing_a_bank_sign_in_after_the_second_factor_went_is_refused_before_the_code_is_spent(
    client, authorizing_provider: AuthorizingProviderAdapter
):
    """The return asks the rule again, since the start's answer may be old by the time the user comes back"""
    headers, user_id = await _sign_up(client)
    await _add_authenticator(user_id)
    state = await _started_state(client, headers, authorizing_provider)
    async with TestSession() as session:
        await session.execute(delete(TotpCredential).where(TotpCredential.user_id == user_id))
        await session.commit()

    refused = await _finish(client, headers, state)

    assert (refused.status_code, refused.json()["detail"]) == (403, _NEEDS_TWO_FACTOR)
    assert authorizing_provider.authorized == [], "the bank's code was exchanged for a connection the account may not have"
    assert await _stored_connections() == []


async def test_a_user_the_allowance_check_refuses_is_not_told_to_set_up_two_factor_sign_in(client):
    """Two-factor sign-in wouldn't give them bank sync, so the provider list says only that they may not link"""
    install_check(refused={AllowanceKind.BANK_SYNC})
    headers, _ = await _sign_up(client)

    body = (await client.get("/bank-sync/providers", headers=headers)).json()

    assert (body["may_link"], body["two_factor_required"]) == (False, False)


async def test_an_account_with_bank_sync_before_the_rule_is_paused_until_an_authenticator_is_turned_on(client):
    """A password-only account linked before upgrading can't Sync now and reads as needing two-factor sign-in

    Both lift once an authenticator is turned on
    """
    headers, user_id = await _sign_up(client)
    account_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id)
    await _commit_link(account_id, connection, importing=False)

    paused = await client.post(f"/accounts/{account_id}/bank-link/sync", headers=headers)
    paused_flag = await _two_factor_required(client, headers)
    await _turn_on_authenticator(client, headers)
    resumed = await client.post(f"/accounts/{account_id}/bank-link/sync", headers=headers)

    assert (paused.status_code, paused.json()["detail"], paused_flag) == (403, _NEEDS_TWO_FACTOR, True)
    assert resumed.status_code == 200, resumed.text
    assert await _two_factor_required(client, headers) is False


async def test_turning_off_the_last_authenticator_with_bank_connections_is_refused_before_the_code_is_checked(client):
    """The refusal comes first, so a wrong code is never asked about and a right one is never spent, and the authenticator stays on"""
    headers, user_id = await _sign_up(client)
    await _turn_on_authenticator(client, headers)
    await _commit_listed_connection(user_id)

    refused = await client.post("/auth/2fa/disable", headers=headers, json={"password": _PASSWORD, "code": "000000"})

    assert (refused.status_code, refused.json()["detail"]) == (409, _TOTP_REMOVAL_REFUSED)
    assert await _totp_enabled(user_id)


async def test_turning_off_the_authenticator_is_allowed_while_a_passkey_remains(client):
    """The passkey still protects bank sync"""
    headers, user_id = await _sign_up(client)
    secret = await _turn_on_authenticator(client, headers)
    await _seed_passkey(str(user_id), b"remaining")
    await _commit_listed_connection(user_id)

    turned_off = await client.post("/auth/2fa/disable", headers=headers, json={"password": _PASSWORD, "code": _fresh_totp_code(secret)})

    assert turned_off.status_code == 204, turned_off.text


async def test_turning_off_the_authenticator_with_no_bank_connection_is_allowed(client):
    """An account with no connection has no bank credential to protect"""
    headers, user_id = await _sign_up(client)
    secret = await _turn_on_authenticator(client, headers)

    turned_off = await client.post("/auth/2fa/disable", headers=headers, json={"password": _PASSWORD, "code": _fresh_totp_code(secret)})

    assert turned_off.status_code == 204, turned_off.text
    assert not await _totp_enabled(user_id)


async def test_removing_the_last_passkey_with_bank_connections_is_refused_before_the_step_up(client):
    """The passkey stays, and the step-up is never asked, so a wrong code gets the bank sync reason"""
    headers, user_id = await _sign_up(client)
    passkey_id = await _seed_passkey(str(user_id), b"only")
    await _commit_listed_connection(user_id)

    refused = await client.post(f"/auth/passkeys/{passkey_id}/remove", headers=headers, json={"password": _PASSWORD, "code": "000000"})

    assert (refused.status_code, refused.json()["detail"]) == (409, _REMOVAL_REFUSED)
    assert [passkey["id"] for passkey in (await client.get("/auth/passkeys", headers=headers)).json()] == [str(passkey_id)]


async def test_removing_a_passkey_is_allowed_while_an_authenticator_remains(client):
    """The authenticator still protects bank sync"""
    headers, user_id = await _sign_up(client)
    secret = await _turn_on_authenticator(client, headers)
    passkey_id = await _seed_passkey(str(user_id), b"spare")
    await _commit_listed_connection(user_id)

    removed = await client.post(
        f"/auth/passkeys/{passkey_id}/remove", headers=headers, json={"password": _PASSWORD, "code": _fresh_totp_code(secret)}
    )

    assert removed.status_code == 204, removed.text


async def test_unlinking_single_sign_on_from_an_account_with_bank_connections_and_no_second_factor_is_refused(client):
    """Signing up through single sign-on, connecting a bank, setting a password and unlinking the provider leaves the link in place"""
    headers, user_id = await _sign_up(client)
    await _link_sign_in_providers(user_id, 1)
    await _commit_listed_connection(user_id)
    [identity_id] = await _identity_ids(user_id)

    refused = await client.post(f"/auth/oidc/identities/{identity_id}/remove", headers=headers, json={"password": _PASSWORD})

    assert (refused.status_code, refused.json()["detail"]) == (409, _UNLINK_REFUSED)
    assert await _identity_ids(user_id) == [identity_id]


async def test_unlinking_single_sign_on_is_allowed_once_an_authenticator_protects_bank_sync(client):
    """The link and its sign-in are removed"""
    headers, user_id = await _sign_up(client)
    secret = await _turn_on_authenticator(client, headers)
    await _link_sign_in_providers(user_id, 1)
    await _commit_listed_connection(user_id)
    [identity_id] = await _identity_ids(user_id)

    unlinked = await client.post(
        f"/auth/oidc/identities/{identity_id}/remove", headers=headers, json={"password": _PASSWORD, "code": _fresh_totp_code(secret)}
    )

    assert unlinked.status_code == 204, unlinked.text
    assert await _identity_ids(user_id) == []
