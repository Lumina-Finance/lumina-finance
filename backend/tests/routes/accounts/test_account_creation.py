import pytest

from tests.routes.accounts._account_helpers import (
    NONEXISTENT_ID,
    _seed_institution,
)
from tests.routes.support import ACCOUNT_PAYLOAD, _create_account, _create_user, _get_auth_header

# --- POST /accounts ---


async def test_create_account_returns_201(client):
    """Valid payload creates an account with correct fields."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers)

    assert resp.status_code == 201
    data = resp.json()
    assert data["name"] == ACCOUNT_PAYLOAD["name"]
    assert data["account_type"] == ACCOUNT_PAYLOAD["account_type"]
    assert data["currency"] == ACCOUNT_PAYLOAD["currency"]
    assert data["is_archived"] is False
    assert data["can_write"] is True
    assert data["id"] is not None
    assert data["created_at"] is not None


async def test_create_account_with_institution(client):
    """Account can be linked to an existing institution; response embeds the summary."""
    inst = await _seed_institution(logo_url="https://cdn.example.com/testbank.png")
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, institution_id=str(inst.id))

    assert resp.status_code == 201
    institution = resp.json()["institution"]
    assert institution is not None
    assert institution["id"] == str(inst.id)
    assert institution["name"] == inst.name
    assert institution["website"] == inst.website
    assert institution["logo_url"] == "https://cdn.example.com/testbank.png"


async def test_create_account_invalid_account_type_returns_422(client):
    """Invalid account_type returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, account_type="not_a_real_type")

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Invalid account type"


async def test_create_account_invalid_account_kind_returns_422(client):
    """Invalid account_kind returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, account_kind="not_a_real_kind")

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Invalid account kind"


@pytest.mark.parametrize("name", ["Every\nday", "Every\tday", "Every\u2028day"], ids=["line break", "tab", "line separator"])
async def test_create_account_puts_its_name_on_one_line(client, name):
    """A name pasted with a line break or tab in it is saved with a space there, so it reads as one line wherever it is written."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, name=name)

    assert resp.status_code == 201
    assert resp.json()["name"] == "Every day"


async def test_create_account_kind_type_mismatch_returns_422(client):
    """Submitting kind=asset with a liability type (or vice versa) returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, account_kind="asset", account_type="credit_card")

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Account kind does not match account type"


async def test_create_account_missing_kind_returns_422(client):
    """Pydantic rejects payloads missing the required account_kind field."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    payload = {k: v for k, v in ACCOUNT_PAYLOAD.items() if k != "account_kind"}
    resp = await client.post("/accounts", json=payload, headers=headers)

    assert resp.status_code == 422


async def test_create_liability_account_succeeds(client):
    """Creating a liability account (credit_card) with kind=liability is accepted and round-trips."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa Infinite",
    )

    assert resp.status_code == 201
    data = resp.json()
    assert data["account_kind"] == "revolving"
    assert data["account_type"] == "credit_card"


async def test_create_liability_with_credit_limit_succeeds(client):
    """Setting credit_limit on a liability account is accepted and round-trips."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
        credit_limit=500_000,
    )

    assert resp.status_code == 201
    assert resp.json()["credit_limit"] == 500_000


async def test_create_account_refuses_a_credit_limit_no_column_can_hold_and_creates_nothing(client):
    """A credit limit of 10 quintillion, past the 64-bit column, is refused on its own field before any account is made"""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
        credit_limit=10_000_000_000_000_000_000,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"][0]["loc"] == ["body", "credit_limit"]
    assert (await client.get("/accounts", headers=headers)).json() == []


async def test_create_liability_without_credit_limit_defaults_null(client):
    """Liability accounts without credit_limit serialize the field as null."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
    )

    assert resp.status_code == 201
    assert resp.json()["credit_limit"] is None


async def test_create_asset_with_credit_limit_returns_422(client):
    """Setting credit_limit on an asset account is rejected."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, credit_limit=500_000)

    assert resp.status_code == 422
    assert resp.json()["detail"] == "credit_limit is only valid on revolving-credit accounts"


async def test_update_liability_credit_limit_succeeds(client):
    """Patching credit_limit on a liability account is accepted."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    create_resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
    )
    account_id = create_resp.json()["id"]

    resp = await client.patch(
        f"/accounts/{account_id}",
        json={"credit_limit": 750_000},
        headers=headers,
    )

    assert resp.status_code == 200
    assert resp.json()["credit_limit"] == 750_000


async def test_update_asset_credit_limit_returns_422(client):
    """Patching credit_limit on an asset account is rejected."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    create_resp = await _create_account(client, headers)
    account_id = create_resp.json()["id"]

    resp = await client.patch(
        f"/accounts/{account_id}",
        json={"credit_limit": 500_000},
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == "credit_limit is only valid on revolving-credit accounts"


async def test_create_liability_with_zero_credit_limit_succeeds(client):
    """A credit limit of zero is a real limit and is accepted."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
        credit_limit=0,
    )

    assert resp.status_code == 201
    assert resp.json()["credit_limit"] == 0


async def test_create_account_with_negative_credit_limit_returns_422(client):
    """A negative credit limit is refused and no account is created."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
        credit_limit=-1,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"][0]["loc"] == ["body", "credit_limit"]
    accounts_resp = await client.get("/accounts", headers=headers)
    assert accounts_resp.json() == []


async def test_update_account_with_negative_credit_limit_returns_422(client):
    """Patching a negative credit limit is refused and the stored limit is kept."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    create_resp = await _create_account(
        client,
        headers,
        account_kind="revolving",
        account_type="credit_card",
        name="Visa",
        credit_limit=500_000,
    )
    account_id = create_resp.json()["id"]

    resp = await client.patch(
        f"/accounts/{account_id}",
        json={"credit_limit": -1},
        headers=headers,
    )

    assert resp.status_code == 422
    assert resp.json()["detail"][0]["loc"] == ["body", "credit_limit"]
    account_resp = await client.get(f"/accounts/{account_id}", headers=headers)
    assert account_resp.json()["credit_limit"] == 500_000


async def test_create_account_invalid_currency_returns_422(client):
    """Non-existent currency code returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, currency="XXX")

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Invalid currency code"


async def test_create_account_invalid_institution_returns_422(client):
    """Non-existent institution ID returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, institution_id=str(NONEXISTENT_ID))

    assert resp.status_code == 422
    assert resp.json()["detail"] == "Institution not found"


async def test_create_account_empty_name_returns_422(client):
    """Empty name returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, name="")

    assert resp.status_code == 422


async def test_create_account_missing_field_returns_422(client):
    """Missing a required field returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    # Missing both currency and account_kind — Pydantic rejects either omission
    payload = {"name": "Test", "account_type": "checking"}
    resp = await client.post("/accounts", json=payload, headers=headers)

    assert resp.status_code == 422


async def test_create_account_without_auth_returns_401(client):
    """POST /accounts without an Authorization header returns 401."""
    resp = await client.post("/accounts", json=ACCOUNT_PAYLOAD)
    assert resp.status_code == 401


async def test_create_account_null_institution_accepted(client):
    """Null institution_id is valid — cash or unlinked accounts serialize institution as null."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, institution_id=None)

    assert resp.status_code == 201
    assert resp.json()["institution"] is None


async def test_create_account_with_all_optional_fields(client):
    """Account created with all optional fields set returns correct values."""
    inst = await _seed_institution()
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(
        client,
        headers,
        institution_id=str(inst.id),
        is_archived=True,
    )

    assert resp.status_code == 201
    data = resp.json()
    assert data["institution"]["id"] == str(inst.id)
    assert data["is_archived"] is True


async def test_create_account_owner_id_cannot_be_hijacked(client):
    """A request naming an owner is refused and creates no account"""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    payload = {**ACCOUNT_PAYLOAD, "owner_id": NONEXISTENT_ID}
    with client.expecting_no_change():
        resp = await client.post("/accounts", json=payload, headers=headers)

    assert resp.status_code == 422
    assert [(error["type"], error["loc"]) for error in resp.json()["detail"]] == [("extra_forbidden", ["body", "owner_id"])]


async def test_create_account_duplicate_names_allowed(client):
    """Multiple accounts with the same name are allowed."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp1 = await _create_account(client, headers, name="Savings")
    resp2 = await _create_account(client, headers, name="Savings")

    assert resp1.status_code == 201
    assert resp2.status_code == 201
    assert resp1.json()["id"] != resp2.json()["id"]


async def test_create_account_with_notes_returns_them_on_detail(client):
    """Notes given at creation are stored and come back from the detail route."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, notes="Account 123-456")

    assert resp.status_code == 201
    assert resp.json()["notes"] == "Account 123-456"
    detail_resp = await client.get(f"/accounts/{resp.json()['id']}", headers=headers)
    assert detail_resp.json()["notes"] == "Account 123-456"


async def test_create_account_without_notes_returns_null_notes(client):
    """An account created without notes has none."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers)

    assert resp.json()["notes"] is None


async def test_create_account_notes_over_limit_returns_422(client):
    """Notes longer than the column allows are refused instead of cut short."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, notes="x" * 2001)

    assert resp.status_code == 422


ABOVE_RANGE_WORDING = "a larger balance than an account can hold"
BELOW_RANGE_WORDING = "a balance further below zero than an account can hold"


@pytest.mark.parametrize(
    ("starting_balance", "wording"),
    [
        (10**20, ABOVE_RANGE_WORDING),
        (2**63, ABOVE_RANGE_WORDING),
        (-(10**20), BELOW_RANGE_WORDING),
        (-(2**63) - 1, BELOW_RANGE_WORDING),
    ],
)
async def test_create_account_refuses_starting_balance_too_large_to_store(client, starting_balance, wording):
    """A starting balance outside the stored range is refused with that direction's wording and no account is left behind."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, starting_balance=starting_balance)

    assert resp.status_code == 422
    assert resp.json()["detail"] == f"{ACCOUNT_PAYLOAD['name']} would end up with {wording}"
    accounts_resp = await client.get("/accounts", headers=headers)
    assert accounts_resp.json() == []


@pytest.mark.parametrize("starting_balance", [2**63 - 1, -(2**63)])
async def test_create_account_accepts_starting_balance_at_the_ends_of_the_stored_range(client, starting_balance):
    """The largest and smallest storable starting balances still create the account."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await _create_account(client, headers, starting_balance=starting_balance)

    assert resp.status_code == 201
    assert resp.json()["current_balance"] == starting_balance
