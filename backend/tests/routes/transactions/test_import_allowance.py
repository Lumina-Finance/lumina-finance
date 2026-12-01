"""What the allowance check refuses in an import: each kind of record the import creates, asked once with how many it adds

An import saves everything or nothing, so a refusal of any kind answers 403 with the check's own
sentence and leaves the account and every other record the import would have created unsaved. An
account or budget in a currency other than the user's main one is asked about once for the currency
"""

import pytest

from app.allowance_hook import AllowanceKind
from tests.routes.support import _account_names, _create_account, _create_user, _get_auth_header
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check, seed_eur_currency, seed_usd_currency
from tests.routes.transactions._helpers import _get_system_category_id
from tests.routes.transactions._import_helpers import (
    _NEW_MAIN_CHEQUING,
    _chequing_mapping,
    _firefly_row,
    _import_run,
    _list_transactions,
    _open_staged_run,
)

_NEW_HOBBIES = {"source": "Hobbies", "create": {"name": "Hobbies", "kind": "expense"}}

# The import creates one account, one category, one merchant and one tag, each asked for as one
_ROW = {
    "account_source": "Main Chequing",
    "category_source": "Hobbies",
    "dt": "2026-04-10",
    "amount": "-1.00",
    "merchant_name": "Costco",
    "tag_names": ["trip"],
}
_PAYLOAD = {"accounts": [_NEW_MAIN_CHEQUING], "categories": [_NEW_HOBBIES], "merchants": [], "tags": [], "rows": [_ROW]}


def _asked_about_records(asked):
    """Return the asks about records an import creates, leaving out its rows and stored transactions, which have their own tests"""
    return [
        request for request in asked if request.kind not in {AllowanceKind.IMPORT_ROWS, AllowanceKind.MIGRATION_ROWS, AllowanceKind.TRANSACTION}
    ]


@pytest.mark.parametrize(
    "kind",
    [AllowanceKind.ACCOUNT, AllowanceKind.CATEGORY, AllowanceKind.MERCHANT, AllowanceKind.TAG],
    ids=["account", "category", "merchant", "tag"],
)
async def test_import_refused_a_kind_it_creates_saves_nothing_at_all(client, kind):
    """Whichever kind is refused, the new account written before it is rolled back too, and the same import then saves whole"""
    headers = _get_auth_header(await _create_user(client))
    asked = install_check(refused={kind})

    refused = await _import_run(client, headers, _PAYLOAD)

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == [], "the account of a refused import was saved"
    assert await _list_transactions(client, headers) == []
    assert [(request.held, request.adding) for request in asked if request.kind == kind] == [(0, 1)], (
        "the import asked once, for how many it adds"
    )

    install_check()
    saved = await _import_run(client, headers, _PAYLOAD)

    assert saved.status_code == 200, saved.text
    assert await _account_names(client, headers) == ["Main Chequing"]


async def test_import_asks_each_kind_once_with_how_many_it_adds_and_how_many_the_user_holds(client):
    """Reused records and an outside account add nothing to ask about, and two category names differing in capitals make one

    The import brings 2 new categories ("Cafe" and "cafe" being one), 3 new merchants, 2 new tags and
    1 new account, beside a category, an account and a merchant it reuses and an account outside the
    tracked ones. The user already holds 1 account, 1 category and 1 merchant of their own
    """
    headers = _get_auth_header(await _create_user(client))
    savings = await _create_account(client, headers, name="Savings")
    assert (await client.post("/categories", json={"name": "Existing", "kind": "expense"}, headers=headers)).status_code == 201
    assert (await client.post("/merchants", json={"name": "Metro"}, headers=headers)).status_code == 201
    groceries_id = await _get_system_category_id(client, headers, "Groceries")
    transfer_id = await _get_system_category_id(client, headers, "Transfer")
    rows = [
        {**_ROW, "merchant_name": "Alpha"},
        {**_ROW, "category_source": "Cafe", "merchant_name": "Beta", "tag_names": ["work"]},
        {**_ROW, "category_source": "cafe", "merchant_name": "Gamma", "tag_names": []},
        {**_ROW, "account_source": "Savings", "category_source": "Groceries", "merchant_name": "Metro", "tag_names": []},
        {
            **_ROW,
            "category_source": "Transfer",
            "amount": "-500.00",
            "merchant_name": None,
            "tag_names": [],
            "counterparty_account_source": "Brokerage elsewhere",
        },
    ]
    payload = {
        "accounts": [
            _NEW_MAIN_CHEQUING,
            {"source": "Savings", "account_id": savings.json()["id"]},
            {"source": "Brokerage elsewhere", "outside": True},
        ],
        "categories": [
            _NEW_HOBBIES,
            {"source": "Cafe", "create": {"name": "Cafe", "kind": "expense"}},
            {"source": "cafe", "create": {"name": "cafe", "kind": "expense"}},
            {"source": "Groceries", "category_id": groceries_id},
            {"source": "Transfer", "category_id": transfer_id},
        ],
        "rows": rows,
    }
    asked = install_check()

    imported = await _import_run(client, headers, payload)

    assert imported.status_code == 200, imported.text
    records = _asked_about_records(asked)
    assert {request.kind: (request.held, request.adding) for request in records} == {
        AllowanceKind.ACCOUNT: (1, 1),
        AllowanceKind.CATEGORY: (1, 2),
        AllowanceKind.MERCHANT: (1, 3),
        AllowanceKind.TAG: (0, 2),
    }
    assert len(records) == 4, "a kind was asked more than once"


async def test_import_reusing_everything_it_names_never_asks_the_check(client):
    """A second import of the same names reuses the user's account, category, merchant and tag, so it adds nothing to ask about"""
    headers = _get_auth_header(await _create_user(client))
    first = await _import_run(client, headers, _PAYLOAD)
    assert first.status_code == 200, first.text
    asked = install_check()
    reused_account = {"accounts": [{"source": "Main Chequing", "account_id": (await client.get("/accounts", headers=headers)).json()[0]["id"]}]}

    again = await _import_run(client, headers, {**_PAYLOAD, **reused_account})

    assert again.status_code == 200, again.text
    assert _asked_about_records(asked) == [], "an import adding no account, category, merchant or tag asked the check"


async def _stage_journal_run_with_budgets(
    client, headers, budget_names: list[str], budget_currency: str = "CAD", account_currency: str = "CAD"
) -> str:
    """Stage a journal import creating an account, with a Groceries budget for each name, each in its currency, and return the run's path"""
    groceries_id = await _get_system_category_id(client, headers, "Groceries")
    chequing = _chequing_mapping()
    chequing["create"]["currency"] = account_currency
    run_id = await _open_staged_run(
        client,
        headers,
        {
            "accounts": [chequing],
            "categories": [],
            "rows": [
                _firefly_row(
                    type="opening balance",
                    dt="2023-12-31",
                    amount="100.00",
                    source_account=None,
                    source_name='Initial balance for "Everyday Chequing"',
                    destination_account="Everyday Chequing",
                    destination_name=None,
                    category=None,
                )
            ],
        },
        "firefly",
    )
    run_path = f"/transactions/import/runs/{run_id}"
    budgets = [
        {
            "name": name,
            "currency": budget_currency,
            "category_sources": [groceries_id],
            "recurrence": None,
            "limits": [{"start": "2023-01-01", "end": "2023-01-31", "amount": "100.00"}],
        }
        for name in budget_names
    ]
    staged = await client.put(
        f"{run_path}/budgets",
        json={"categories": [{"source": groceries_id, "category_id": groceries_id}], "budgets": budgets},
        headers=headers,
    )
    assert staged.status_code == 204, staged.text
    return run_path


async def test_import_of_two_budgets_asks_once_with_the_one_the_user_already_holds(client):
    """Two new budgets beside one the user has make one ask, holding 1 and adding 2, and the import is saved"""
    headers = _get_auth_header(await _create_user(client))
    category = await client.post("/categories", json={"name": "Hobbies", "kind": "expense"}, headers=headers)
    existing = {"name": "March", "currency": "CAD", "recurrence_freq": "monthly", "recurrence_dom": 1, "category_ids": [category.json()["id"]]}
    assert (await client.post("/base-budgets", json=existing, headers=headers)).status_code == 201
    run_path = await _stage_journal_run_with_budgets(client, headers, ["Groceries", "Dining"])
    asked = install_check()

    requested = await client.post(f"{run_path}/journal/commit", headers=headers)
    committed = await client.get(f"{run_path}/journal/commit", headers=headers)

    assert requested.status_code == 202, requested.text
    assert committed.status_code == 200, committed.text
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.BUDGET] == [(1, 2)]
    assert [request for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [], "a main currency budget was asked about"


async def test_import_of_budgets_refused_saves_nothing_at_all(client):
    """A journal import whose budgets are refused leaves the new account it also creates unsaved"""
    headers = _get_auth_header(await _create_user(client))
    run_path = await _stage_journal_run_with_budgets(client, headers, ["Groceries"])
    asked = install_check(refused={AllowanceKind.BUDGET})

    requested = await client.post(f"{run_path}/journal/commit", headers=headers)
    refused = await client.get(f"{run_path}/journal/commit", headers=headers)

    assert requested.status_code == 202, requested.text
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == [], "the account of a refused import was saved"
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.BUDGET] == [(0, 1)]


async def test_import_creating_an_account_in_another_currency_refused_saves_nothing_at_all(client):
    """A US dollar account beside a Canadian dollar main currency is refused with the check's sentence, while a Canadian dollar one saves"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    usd_account = {"source": "Main Chequing", "create": {"name": "Main Chequing", "account_type": "checking", "currency": "USD"}}
    asked = install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})

    refused = await _import_run(client, headers, {**_PAYLOAD, "accounts": [usd_account]})

    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == [], "the account of a refused import was saved"
    assert await _list_transactions(client, headers) == []
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [(None, 0)]

    saved = await _import_run(client, headers, _PAYLOAD)

    assert saved.status_code == 200, saved.text
    assert await _account_names(client, headers) == ["Main Chequing"]
    assert len([request for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES]) == 1, (
        "an account in the main currency was asked about"
    )


async def test_import_of_a_budget_in_another_currency_refused_saves_nothing_at_all(client):
    """A journal import with a US dollar budget is refused with the check's sentence, so neither its account nor its transactions are saved"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    run_path = await _stage_journal_run_with_budgets(client, headers, ["Groceries"], budget_currency="USD")
    asked = install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})

    requested = await client.post(f"{run_path}/journal/commit", headers=headers)
    refused = await client.get(f"{run_path}/journal/commit", headers=headers)

    assert requested.status_code == 202, requested.text
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == [], "the account of a refused import was saved"
    assert await _list_transactions(client, headers) == []
    assert (await client.get("/base-budgets", headers=headers)).json() == []
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [(None, 0)]


async def test_import_asks_about_other_currencies_once_for_each_and_never_for_the_main_one(client):
    """Accounts in CAD, USD and usd ask once, for USD alone, and the preview a run is staged for asks nothing"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    accounts = [
        _NEW_MAIN_CHEQUING,
        {"source": "Cash A", "create": {"name": "Cash A", "account_type": "checking", "currency": "USD"}},
        {"source": "Cash B", "create": {"name": "Cash B", "account_type": "checking", "currency": "usd"}},
    ]
    payload = {**_PAYLOAD, "accounts": accounts}
    asked = install_check()

    await _open_staged_run(client, headers, payload)

    assert _asked_about_records(asked) == [], "staging a run for preview asked the check"

    saved = await _import_run(client, headers, payload)

    assert saved.status_code == 200, saved.text
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [(None, 0)]


async def test_import_of_two_different_other_currencies_asks_once_for_each(client):
    """Accounts in USD and EUR ask twice, once for each currency"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    await seed_eur_currency()
    accounts = [
        _NEW_MAIN_CHEQUING,
        {"source": "Cash A", "create": {"name": "Cash A", "account_type": "checking", "currency": "USD"}},
        {"source": "Cash B", "create": {"name": "Cash B", "account_type": "checking", "currency": "EUR"}},
    ]
    asked = install_check()

    saved = await _import_run(client, headers, {**_PAYLOAD, "accounts": accounts})

    assert saved.status_code == 200, saved.text
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [(None, 0), (None, 0)]


async def test_import_of_an_unsupported_currency_answers_422_before_the_check_is_asked(client):
    """The file's own mistake is told first, as on the routes that add one record"""
    headers = _get_auth_header(await _create_user(client))
    unsupported = {"source": "Main Chequing", "create": {"name": "Main Chequing", "account_type": "checking", "currency": "XXX"}}
    asked = install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})

    refused = await _import_run(client, headers, {**_PAYLOAD, "accounts": [unsupported]})

    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == "Invalid currency code: XXX"
    assert [request for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == []


async def test_import_of_two_budgets_in_another_currency_asks_about_it_once(client):
    """Two US dollar budgets in one journal import make one ask for US dollars"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    run_path = await _stage_journal_run_with_budgets(client, headers, ["Groceries", "Dining"], budget_currency="USD")
    asked = install_check()

    requested = await client.post(f"{run_path}/journal/commit", headers=headers)
    committed = await client.get(f"{run_path}/journal/commit", headers=headers)

    assert requested.status_code == 202, requested.text
    assert committed.status_code == 200, committed.text
    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.FOREIGN_CURRENCIES] == [(None, 0)]


async def test_import_of_a_budget_in_the_main_currency_beside_an_account_in_another_is_refused_and_saves_nothing(client):
    """A journal import whose account is in US dollars is refused even when its budget is in Canadian dollars"""
    headers = _get_auth_header(await _create_user(client))
    await seed_usd_currency()
    run_path = await _stage_journal_run_with_budgets(client, headers, ["Groceries"], account_currency="USD")
    install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})

    requested = await client.post(f"{run_path}/journal/commit", headers=headers)
    refused = await client.get(f"{run_path}/journal/commit", headers=headers)

    assert requested.status_code == 202, requested.text
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == ALLOWANCE_REASON
    assert await _account_names(client, headers) == []
    assert await _list_transactions(client, headers) == []
    assert (await client.get("/base-budgets", headers=headers)).json() == []
