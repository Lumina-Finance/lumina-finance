from app.models.base import InstitutionStatus
from app.models.currency import Currency
from app.models.institution import Institution
from tests.conftest import TestSession
from tests.routes.support import _create_user, _get_auth_header, sign_up_confirmed

# Shared with the bank-sync tests, so they live in support. They're imported as themselves to keep
# this package's tests importing them from here
from tests.routes.support.transaction_helpers import _create_transaction as _create_transaction
from tests.routes.support.transaction_helpers import _get_system_category_id as _get_system_category_id

NONEXISTENT_ID = "00000000-0000-0000-0000-000000000000"


async def _seed_usd_currency():
    """Seed a USD currency row directly in the database for fx_rate validation tests

    Inserts via raw session (not the API) because currencies are seeded data,
    not user-created resources
    """
    async with TestSession() as session:
        # Insert USD as seeded currency data for transaction FX validation tests
        session.add(Currency(id="USD", name="US Dollar", symbol="$", minor_unit_exponent=2))
        await session.commit()


async def _seed_jpy_currency():
    """Seed a JPY currency row directly, a currency whose minor unit exponent is 0"""
    async with TestSession() as session:
        # Insert JPY as seeded currency data, whose amounts have no decimal places
        session.add(Currency(id="JPY", name="Japanese Yen", symbol="¥", minor_unit_exponent=0))
        await session.commit()


async def _seed_institution():
    """Seed an institution directly for import-created account linking"""
    async with TestSession() as session:
        # Insert a canonical institution row so import mappings can link accounts
        inst = Institution(
            status=InstitutionStatus.CANONICAL,
            name="Test Bank",
            country_code="CA",
            website="https://testbank.example.com",
        )
        session.add(inst)
        await session.commit()
        await session.refresh(inst)
        return inst


async def _create_category(client, headers, **overrides):
    """Create a category via POST /categories

    Defaults: name="Test Groceries", kind="expense"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {"name": "Test Expense", "kind": "expense", **overrides}
    return await client.post("/categories", json=payload, headers=headers)


async def _create_account(client, headers, **overrides):
    """Create an account via POST /accounts

    Defaults: account_type="checking", name="Main Chequing", currency="CAD"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {
        "account_kind": "asset",
        "account_type": "checking",
        "name": "Main Chequing",
        "currency": "CAD",
        **overrides,
    }
    return await client.post("/accounts", json=payload, headers=headers)


async def _create_merchant(client, headers, **overrides):
    """Create a merchant via POST /merchants

    Defaults: name="Costco"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {"name": "Costco", **overrides}
    return await client.post("/merchants", json=payload, headers=headers)


async def _create_tag(client, headers, **overrides):
    """Create a tag via POST /tags

    Defaults: name="vacation"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {"name": "vacation", **overrides}
    return await client.post("/tags", json=payload, headers=headers)


async def _refund(client, headers, account_id, category_id, expense_id, **overrides):
    """Create a refund of an expense through POST /transactions"""
    return (
        await _create_transaction(
            client,
            headers,
            account_id,
            category_id,
            **{"amount": 5000, "refund_of_transaction_id": expense_id, **overrides},
        )
    ).json()


async def _get(client, headers, transaction_id):
    """Fetch one transaction's response body"""
    return (await client.get(f"/transactions/{transaction_id}", headers=headers)).json()


async def _link(client, headers, refund_id, original_id):
    """Link an existing transaction as the refund of an expense"""
    return await client.post(
        f"/transactions/{refund_id}/refund-link",
        json={"original_transaction_id": original_id},
        headers=headers,
    )


async def _setup_user_with_deps(client, email="test@example.com", name_prefix="Main"):
    """Sign up a user and create the minimum dependencies for a transaction

    Creates one account and one category — the required FKs for any transaction
    Pass a different email/name_prefix to create an isolated second user

    Args:
        client: The async test client
        email: Email for signup. Must be unique per test to avoid conflicts
        name_prefix: Prefix for the account and category names

    Returns:
        Tuple of (auth_headers, account_id, category_id)
    """
    if email == "test@example.com":
        signup_resp = await _create_user(client)
    else:
        signup_resp = await sign_up_confirmed(
            client,
            {
                "email": email,
                "password": "SecurePassword123!",
                "first_name": name_prefix,
                "tz": "America/Toronto",
                "base_currency": "CAD",
            },
        )
    headers = _get_auth_header(signup_resp)
    account_resp = await _create_account(client, headers, name=f"{name_prefix} Chequing")
    category_resp = await _create_category(client, headers, name=f"{name_prefix} Groceries")
    return headers, account_resp.json()["id"], category_resp.json()["id"]


async def _split_setup(client):
    """A user with an account, two expense categories and a merchant, for the tests of split transactions

    Returns:
        Tuple of (auth_headers, account_id, groceries_id, household_id, merchant_id)
    """
    headers, account_id, groceries_id = await _setup_user_with_deps(client)
    household_id = (await _create_category(client, headers, name="Household")).json()["id"]
    merchant_id = (await _create_merchant(client, headers, name="Costco")).json()["id"]
    return headers, account_id, groceries_id, household_id, merchant_id


def _part(category_id, merchant_id, amount, **overrides):
    """One part of a split transaction as a request sends it"""
    return {"category_id": category_id, "merchant_id": merchant_id, "amount": amount, **overrides}


async def _balance(client, headers, account_id):
    """The account's latest end-of-day balance from March 2026 on, or zero when it has none"""
    resp = await client.get(f"/accounts/{account_id}/snapshots", params={"from_date": "2026-03-01"}, headers=headers)
    return resp.json()[-1]["balance"] if resp.json() else 0


# The refusals a split's tests read, spelled out since their wording is what the user sees
_SPLIT_FOLDER = "A split transaction's category, merchant and tags come from its parts. Please change them in its parts"
_PART_DELETE = "A part can't be deleted on its own. Please remove it in its split transaction's window"
_PART_FIELDS = "A part's amount, date and account come from its split transaction. Please change them there"
_PART_SPLIT = "A part can't be split"
_PART_TRANSFER = "A part can't be a transfer or a balance adjustment"
_UNKNOWN_PART = "This part isn't one of the transaction's parts"
_SHARED_SPLIT = "Only transactions in your own accounts can be split"
_LINKED_PART_REMOVAL = "Please unlink this part's refunds before removing it"
_SPLIT_AMOUNT = "The parts must add up to the new amount. Please change the parts with it"
_BULK_SHARED = (
    "Split transactions and their parts can't take a new account, date or direction in bulk. "
    "Please change them in the split transaction's window"
)
_BULK_FOLDER = "A split transaction's category, merchant and tags come from its parts. Please leave split transactions out of this edit"
