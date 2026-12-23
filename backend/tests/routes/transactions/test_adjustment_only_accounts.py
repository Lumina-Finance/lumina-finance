"""Property and vehicle accounts take only balance adjustments, on create, update and bulk update."""

import pytest

from tests.routes.transactions._helpers import (
    _create_account,
    _create_transaction,
    _get_system_category_id,
    _setup_user_with_deps,
)

ADJUSTMENT_ONLY_DETAIL = "Property and vehicle accounts only take balance adjustments"


async def _create_asset_account(client, headers, account_type):
    """Create a property or vehicle account and return its id."""
    resp = await _create_account(client, headers, account_type=account_type, name=f"My {account_type}")
    assert resp.status_code == 201
    return resp.json()["id"]


async def _read(client, headers, txn_id):
    """Return a transaction as the API shows it."""
    return (await client.get(f"/transactions/{txn_id}", headers=headers)).json()


@pytest.mark.parametrize("account_type", ["property", "vehicle"])
async def test_create_on_adjustment_only_account_refuses_other_categories_and_takes_adjustments(client, account_type):
    """An expense is refused on the account and a balance adjustment is stored."""
    headers, _, expense_category_id = await _setup_user_with_deps(client)
    account_id = await _create_asset_account(client, headers, account_type)
    balance_adjustment_id = await _get_system_category_id(client, headers, "Balance Adjustment")

    refused = await _create_transaction(client, headers, account_id, expense_category_id)
    accepted = await _create_transaction(client, headers, account_id, balance_adjustment_id, amount=5000)

    assert refused.status_code == 422
    assert refused.json()["detail"] == ADJUSTMENT_ONLY_DETAIL
    assert accepted.status_code == 201


async def test_create_on_property_account_refuses_another_system_category(client):
    """Only Balance Adjustment passes, not any system category, so a system Transfer is refused."""
    headers, _, _ = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    transfer_id = await _get_system_category_id(client, headers, "Transfer")

    resp = await _create_transaction(client, headers, property_id, transfer_id)

    assert resp.status_code == 422
    assert resp.json()["detail"] == ADJUSTMENT_ONLY_DETAIL


async def test_update_refuses_moving_an_expense_onto_a_property_account(client):
    """A move puts the expense's category on the property account, so it is refused and the row stays put."""
    headers, checking_id, expense_category_id = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    txn_id = (await _create_transaction(client, headers, checking_id, expense_category_id)).json()["id"]

    resp = await client.patch(f"/transactions/{txn_id}", json={"account_id": property_id}, headers=headers)

    assert resp.status_code == 422
    assert resp.json()["detail"] == ADJUSTMENT_ONLY_DETAIL
    assert (await _read(client, headers, txn_id))["account_id"] == checking_id


async def test_update_refuses_changing_an_adjustment_category_on_a_property_account(client):
    """A balance adjustment on the account can't become another category, while its notes still change."""
    headers, _, expense_category_id = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    balance_adjustment_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    txn_id = (await _create_transaction(client, headers, property_id, balance_adjustment_id, amount=5000)).json()["id"]

    refused = await client.patch(f"/transactions/{txn_id}", json={"category_id": expense_category_id}, headers=headers)
    accepted = await client.patch(f"/transactions/{txn_id}", json={"notes": "Appraisal"}, headers=headers)

    assert refused.status_code == 422
    assert refused.json()["detail"] == ADJUSTMENT_ONLY_DETAIL
    assert accepted.status_code == 200
    assert (await _read(client, headers, txn_id))["category_id"] == balance_adjustment_id


async def test_update_moves_an_adjustment_off_a_property_account(client):
    """The check reads the account the row ends up in, so a move to checking is accepted."""
    headers, checking_id, _ = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    balance_adjustment_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    txn_id = (await _create_transaction(client, headers, property_id, balance_adjustment_id, amount=5000)).json()["id"]

    resp = await client.patch(f"/transactions/{txn_id}", json={"account_id": checking_id}, headers=headers)

    assert resp.status_code == 200
    assert (await _read(client, headers, txn_id))["account_id"] == checking_id


async def test_bulk_update_refuses_moving_expenses_onto_a_property_account(client):
    """A bulk move is held to the same rule as a single one, and no row moves."""
    headers, checking_id, expense_category_id = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    txn_id = (await _create_transaction(client, headers, checking_id, expense_category_id)).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [txn_id], "account_id": property_id},
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == ADJUSTMENT_ONLY_DETAIL
    assert (await _read(client, headers, txn_id))["account_id"] == checking_id


async def test_bulk_update_refuses_recategorising_adjustments_on_a_property_account(client):
    """A bulk category change on the account's adjustments is refused, and the category stays."""
    headers, _, expense_category_id = await _setup_user_with_deps(client)
    property_id = await _create_asset_account(client, headers, "property")
    balance_adjustment_id = await _get_system_category_id(client, headers, "Balance Adjustment")
    txn_id = (await _create_transaction(client, headers, property_id, balance_adjustment_id, amount=5000)).json()["id"]

    resp = await client.patch(
        "/transactions/bulk",
        json={"transaction_ids": [txn_id], "category_id": expense_category_id},
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == ADJUSTMENT_ONLY_DETAIL
    assert (await _read(client, headers, txn_id))["category_id"] == balance_adjustment_id
