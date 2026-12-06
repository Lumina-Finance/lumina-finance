"""The types of account a bank account can be linked to

For now only chequing, savings and credit card accounts take a link. Every link and every list of
bank accounts goes through one check, which the service tests run for each type, so these tests
prove each way in reaches it: linking, the link flow's list, and the accounts Settings offers
"""

from datetime import UTC, datetime

import pytest

from app.models.base import ACCOUNT_KIND_BY_TYPE, AccountType
from app.services.bank_sync import links
from app.services.bank_sync.providers.registry import load_adapters
from tests.routes.support.bank_sync_helpers import _commit_listed_connection, _link, _new_account, _sign_up
from tests.routes.support.link_helpers import _NOW
from tests.services.bank_sync.fake_provider import use_adapter

_REASON = "Accounts of this type can't be linked to a bank yet"


async def _new_typed_account(client, headers, account_type: AccountType) -> str:
    """Create a CAD account of a type through the API and return its id"""
    return await _new_account(
        client, headers, "Everyday", account_type=account_type.value, account_kind=ACCOUNT_KIND_BY_TYPE[account_type].value
    )


@pytest.mark.parametrize("provider", sorted(load_adapters()))
async def test_link_to_an_account_of_another_type_is_refused_and_saves_nothing(client, pin_clock, monkeypatch, provider):
    """A mortgage takes no bank account through any provider, even though the link flow's list may be out of date"""
    use_adapter(monkeypatch, load_adapters()[provider]())
    pin_clock(_NOW, links)
    headers, user_id = await _sign_up(client)
    account_id = await _new_typed_account(client, headers, AccountType.MORTGAGE)
    connection = await _commit_listed_connection(user_id, discovered_at=_NOW, provider=provider, provider_name=provider)

    refused = await _link(client, headers, account_id, connection.id)

    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == _REASON
    status = await client.get(f"/accounts/{account_id}/bank-link", headers=headers)
    assert status.json()["link"] is None


async def test_the_list_of_bank_accounts_holds_each_one_off_for_an_account_of_another_type(client):
    """For a mortgage, the link flow's list marks every bank account unavailable with the reason"""
    headers, user_id = await _sign_up(client)
    account_id = await _new_typed_account(client, headers, AccountType.MORTGAGE)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=datetime.now(UTC))

    response = await client.get(f"/bank-sync/connections/{connection.id}/accounts", params={"for_account_id": account_id}, headers=headers)

    assert response.status_code == 200, response.text
    assert [
        (account["linkable"], account["unavailable_reason"], account["unavailable_message"]) for account in response.json()["accounts"]
    ] == [(False, "account_type", _REASON)] * 2


async def test_settings_offer_a_bank_account_only_the_accounts_of_a_type_bank_sync_supports(client):
    """Beside a chequing account, the loan and the investment account are left out of the accounts a bank account can take"""
    headers, user_id = await _sign_up(client)
    chequing_id = await _new_account(client, headers, "Chequing")
    await _new_account(client, headers, "Car", account_type="loan", account_kind="amortizing")
    await _new_account(client, headers, "Brokerage", account_type="investment", account_kind="asset")
    await _commit_listed_connection(user_id, discovered_at=datetime.now(UTC))

    response = await client.get("/bank-sync/connections", headers=headers)

    assert response.status_code == 200, response.text
    assert [account["eligible_account_ids"] for account in response.json()[0]["accounts"]] == [[chequing_id]]
