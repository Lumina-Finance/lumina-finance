"""Setting up many accounts from one connection's bank accounts in a single save

One save links existing accounts, creates accounts and links them, and creates accounts of a type bank sync
doesn't take without a link. It is all or nothing, so one refused bank account leaves no account, link,
adjustment or import behind. An account made without a link has nothing else tying it to its bank account,
so sending the same save twice, or opening the table again, must not make a second one
"""

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select, update

from app.models.account import Account
from app.models.bank_connection import BankAccountLink, BankConnection, BankExternalAccount, BankImportKind, BankLinkState
from app.models.bank_sync_job import BankSyncJob
from app.models.transaction import Transaction
from app.services.bank_sync import account_setup, availability, links
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check, refuse_other_currencies
from tests.routes.support.auth_helpers import _create_second_user, _get_auth_header
from tests.routes.support.bank_sync_helpers import (
    _build_external_account,
    _build_unlinked_link,
    _commit_link,
    _commit_listed_connection,
    _new_account,
    _new_group_account,
    _queued_jobs,
    _record_ledger,
    _sign_up,
)
from tests.routes.support.link_helpers import _NOW
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.support.query_helpers import _recorded_statements

# Noon on October 4 in Toronto is _NOW, so an import from 1 September is inside every provider's history
_START = "2026-09-01"


@pytest.fixture(autouse=True)
def _pinned_now(pin_clock):
    """Pin the time the setup and link services read"""
    pin_clock(_NOW, account_setup, links)


async def _change_bank_account(connection: BankConnection, external_id: str, **values) -> None:
    """Commit new values on one of the connection's bank accounts, as a later listing would"""
    async with TestSession() as session:
        await session.execute(
            update(BankExternalAccount)
            .where(BankExternalAccount.connection_id == connection.id, BankExternalAccount.external_id == external_id)
            .values(**values)
        )
        await session.commit()


async def _set_up(client, headers, connection: BankConnection, *rows: dict, start_date: str = _START):
    """Send one save through the route"""
    return await client.post(
        f"/bank-sync/connections/{connection.id}/setup", json={"start_date": start_date, "accounts": list(rows)}, headers=headers
    )


async def _read_setup(client, headers, connection: BankConnection) -> dict:
    """Read what is left to set up through the route"""
    response = await client.get(f"/bank-sync/connections/{connection.id}/setup", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _new(external_id: str, name: str, account_type: str) -> dict:
    """Return the row creating an account for a bank account"""
    return {"external_account_id": external_id, "create": {"name": name, "account_type": account_type}}


async def _stored() -> tuple[int, int, int, int]:
    """Count the stored accounts, links, transactions and jobs"""
    async with TestSession() as session:
        return tuple(
            [await session.scalar(select(func.count()).select_from(model)) for model in (Account, BankAccountLink, Transaction, BankSyncJob)]
        )


async def test_one_save_links_an_account_and_creates_linked_and_manual_ones(client):
    """Everyday is linked, a new savings account and card are created and linked, and a mortgage and an investment account take no link

    All three links import from 1 September in one import. The bank's 250,000.00 on the mortgage is saved as owed and its 100.00
    on the investment account as held, while the savings account waits for its import at zero
    """
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", "ACT-4", "ACT-5", discovered_at=_NOW)
    for external_id, balance in {"ACT-2": 5000, "ACT-4": 25000000, "ACT-5": 10000}.items():
        await _change_bank_account(connection, external_id, balance=balance)

    response = await _set_up(
        client,
        headers,
        connection,
        {"external_account_id": "ACT-1", "account_id": everyday_id},
        _new("ACT-2", "Rainy Day", "savings"),
        _new("ACT-3", "Harbour Visa", "credit_card"),
        _new("ACT-4", "Home Loan", "mortgage"),
        _new("ACT-5", "Brokerage", "investment"),
    )

    assert response.status_code == 200, response.text
    accounts = {account["name"]: account for account in (await client.get("/accounts", headers=headers)).json()}
    assert {name: (account["account_type"], account["currency"], account["current_balance"]) for name, account in accounts.items()} == {
        "Everyday": ("checking", "CAD", 0),
        "Rainy Day": ("savings", "CAD", 0),
        "Harbour Visa": ("credit_card", "CAD", 0),
        "Home Loan": ("mortgage", "CAD", -25000000),
        "Brokerage": ("investment", "CAD", 10000),
    }
    bank_accounts = {account["external_id"]: account for account in response.json()["accounts"]}
    assert {key: (account["linked_account_id"], account["set_up_account_id"]) for key, account in bank_accounts.items()} == {
        "ACT-1": (everyday_id, None),
        "ACT-2": (accounts["Rainy Day"]["id"], None),
        "ACT-3": (accounts["Harbour Visa"]["id"], None),
        "ACT-4": (None, accounts["Home Loan"]["id"]),
        "ACT-5": (None, accounts["Brokerage"]["id"]),
    }
    async with TestSession() as session:
        stored = (await session.execute(select(BankAccountLink.import_start, BankAccountLink.checkpoint, BankAccountLink.importing))).all()
    assert [tuple(link) for link in stored] == [(date(2026, 9, 1), date(2026, 8, 31), True)] * 3
    assert [(kind, discovers) for kind, _, discovers in await _queued_jobs()] == [("initial", False)]
    assert (await _read_setup(client, headers, connection))["bank_accounts"] == []


@pytest.mark.parametrize(
    ("change", "status_code", "detail"),
    [
        ({"currency": "USD"}, 422, "Everyday Chequing is in USD, but Everyday is in CAD"),
        ({"listed": False}, 404, "Fake Bank no longer returns one of these bank accounts. Please check the list and try again"),
        ({"currency": "https://points.example"}, 422, "Everyday Chequing uses a currency of its own, so no link is possible"),
    ],
)
async def test_one_refused_bank_account_leaves_nothing_saved(client, change, status_code, detail):
    """The last bank account can't be linked, so neither the new loan before it, its balance nor any link or import is kept"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-9", discovered_at=_NOW)
    await _change_bank_account(connection, "ACT-1", balance=-900000)
    await _change_bank_account(connection, "ACT-9", **change)
    before = await _stored()

    refused = await _set_up(
        client,
        headers,
        connection,
        _new("ACT-1", "Car Loan", "loan"),
        _new("ACT-2", "Rainy Day", "savings"),
        {"external_account_id": "ACT-9", "account_id": everyday_id},
    )

    assert (refused.status_code, refused.json()["detail"]) == (status_code, detail)
    assert await _stored() == before


async def test_the_same_save_sent_twice_makes_one_manual_account(client):
    """A mortgage has no link to refuse a repeat, so a second save after a lost answer is refused by name"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    row = _new("ACT-1", "Home Loan", "mortgage")
    assert (await _set_up(client, headers, connection, row)).status_code == 200

    repeated = await _set_up(client, headers, connection, row)

    assert (repeated.status_code, repeated.json()["detail"]) == (409, "Everyday Chequing is already set up as Home Loan")
    assert (await _stored())[0] == 1


async def test_two_saves_at_once_make_one_manual_account(client):
    """Two tabs confirming the same mortgage together leave one, since the second waits for the first and finds it"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    row = _new("ACT-1", "Home Loan", "mortgage")

    requests: list[asyncio.Task] = []
    try:
        async with asyncio.timeout(10), TestSession() as holder:
            await holder.execute(select(BankExternalAccount.id).where(BankExternalAccount.connection_id == connection.id).with_for_update())
            holder_pid = await holder.scalar(select(func.pg_backend_pid()))
            requests += [asyncio.create_task(_set_up(client, headers, connection, row)) for _ in range(2)]
            await _wait_until_waiting_on(holder_pid, asyncio.gather(*requests), waiters=2)
            await holder.commit()
            answers = await asyncio.gather(*requests)
    finally:
        await _cancel_unfinished(requests)

    assert sorted(answer.status_code for answer in answers) == [200, 409]
    assert (await _stored())[0] == 1


async def test_a_deleted_manual_account_can_be_set_up_again(client):
    """Deleting the account a bank account was set up as puts the bank account back in the table"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    made = await _set_up(client, headers, connection, _new("ACT-1", "Home Loan", "mortgage"))
    account_id = made.json()["accounts"][0]["set_up_account_id"]

    assert (await client.delete(f"/accounts/{account_id}", headers=headers)).status_code == 204

    assert [account["external_id"] for account in (await _read_setup(client, headers, connection))["bank_accounts"]] == ["ACT-1"]


async def test_the_list_holds_what_is_left_with_what_each_could_take(client):
    """A linked bank account is left out, a US one takes only the US account, and the days span the provider's history through today

    Everyday's latest transaction is given so the table can say its import starts after it
    """
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    travel_id = await _new_account(client, headers, "Travel", currency="USD")
    linked_id = await _new_account(client, headers, "Linked")
    await _record_ledger(client, headers, everyday_id, ("2026-09-20", 100000))
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", discovered_at=_NOW)
    await _change_bank_account(connection, "ACT-2", currency="USD", balance=4200, balance_at=_NOW)
    await _commit_link(linked_id, connection, external_account_id="ACT-3")

    setup = await _read_setup(client, headers, connection)

    assert [(account["external_id"], account["eligible_account_ids"], account["balance"]) for account in setup["bank_accounts"]] == [
        ("ACT-1", [everyday_id], None),
        ("ACT-2", [travel_id], 4200),
    ]
    assert setup["latest_transaction_dates"] == {everyday_id: "2026-09-20"}
    assert (setup["latest_start_date"], setup["discovery_pending"], setup["discovered"]) == ("2026-10-04", False, True)


async def test_a_start_outside_the_providers_history_is_refused(client):
    """The first day the list allows is accepted and the day before is refused, with nothing created"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    earliest = date.fromisoformat((await _read_setup(client, headers, connection))["earliest_start_date"])
    row = _new("ACT-1", "Rainy Day", "savings")

    refused = await _set_up(client, headers, connection, row, start_date=(earliest - timedelta(days=1)).isoformat())
    assert refused.status_code == 422
    assert (await _stored())[0] == 0

    assert (await _set_up(client, headers, connection, row, start_date=earliest.isoformat())).status_code == 200


async def test_an_account_imports_from_the_chosen_day_or_after_its_latest_transaction_if_later(client):
    """The chosen 1 September counts for every account without transactions from then on

    Everyday's latest transaction is on 20 September, so its import starts on the 21st, and a
    transaction dated after today doesn't move that. Holiday has one today, the last day an import may
    start on, so it starts today. First Day's is on 1 September itself, so it starts on the 2nd. Old
    Savings' latest is before the chosen day, so it starts on that day like the empty and new accounts
    """
    headers, user_id = await _sign_up(client)
    ids = {name: await _new_account(client, headers, name) for name in ("Everyday", "Holiday", "First Day", "Old Savings", "Empty")}
    await _record_ledger(client, headers, ids["Everyday"], ("2026-08-15", 100), ("2026-09-20", 100), ("2026-10-20", 100))
    await _record_ledger(client, headers, ids["Holiday"], ("2026-10-04", 100))
    await _record_ledger(client, headers, ids["First Day"], ("2026-09-01", 100))
    await _record_ledger(client, headers, ids["Old Savings"], ("2026-08-10", 100))
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", "ACT-4", "ACT-5", "ACT-6", discovered_at=_NOW)
    rows = [{"external_account_id": f"ACT-{number}", "account_id": account_id} for number, account_id in enumerate(ids.values(), start=1)]

    response = await _set_up(client, headers, connection, *rows, _new("ACT-6", "Rainy Day", "savings"))

    assert response.status_code == 200, response.text
    async with TestSession() as session:
        stored = await session.execute(
            select(Account.name, BankAccountLink.import_start).join(Account, Account.id == BankAccountLink.account_id)
        )
        starts = {name: start for name, start in stored}
    assert starts == {
        "Everyday": date(2026, 9, 21),
        "Holiday": date(2026, 10, 4),
        "First Day": date(2026, 9, 2),
        "Old Savings": date(2026, 9, 1),
        "Empty": date(2026, 9, 1),
        "Rainy Day": date(2026, 9, 1),
    }


@pytest.mark.parametrize("state", [BankLinkState.ACTIVE, BankLinkState.CHOOSE_ACCOUNT])
async def test_an_account_with_a_live_link_is_refused(client, state):
    """Neither a linked account nor one waiting for its bank account to be chosen again is moved to another bank account"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    await _commit_link(everyday_id, connection, external_account_id="ACT-1", state=state)

    refused = await _set_up(client, headers, connection, {"external_account_id": "ACT-2", "account_id": everyday_id})

    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"].startswith("Everyday ")
    async with TestSession() as session:
        assert list(await session.scalars(select(BankAccountLink.external_account_id))) == ["ACT-1"]


async def test_an_account_linked_before_is_linked_again_as_a_relink(client):
    """An ended link on the account makes this one a relink, as linking it from its own page does"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    async with TestSession() as session:
        session.add(_build_unlinked_link(await session.get(Account, uuid.UUID(everyday_id))))
        await session.commit()

    response = await _set_up(client, headers, connection, {"external_account_id": "ACT-1", "account_id": everyday_id})

    assert response.status_code == 200, response.text
    async with TestSession() as session:
        kind = await session.scalar(select(BankAccountLink.import_kind).where(BankAccountLink.state == BankLinkState.ACTIVE))
    assert kind == BankImportKind.RELINK


async def test_a_bank_account_linked_meanwhile_through_another_connection_is_refused(client, monkeypatch):
    """A save that missed a link committed just before it is still refused whole, by the one-ledger-per-bank-account rule"""
    headers, user_id = await _sign_up(client)
    savings_id = await _new_account(client, headers, "Savings")
    first = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    second = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    await _commit_link(savings_id, first, external_account_id="ACT-1")

    async def read_none(_db, _user_id):
        """Read as if Savings' link committed after this request read the user's links"""
        return {}

    monkeypatch.setattr(account_setup, "read_linked_bank_accounts", read_none)
    before = await _stored()
    refused = await _set_up(client, headers, second, _new("ACT-1", "Rainy Day", "savings"))

    assert refused.status_code == 409, refused.text
    assert await _stored() == before


async def test_accounts_that_arent_the_users_own_are_refused(client):
    """A group's account is refused, and another user finds neither the connection to read nor to save through"""
    headers, user_id = await _sign_up(client)
    group_account_id = await _new_group_account(client, headers)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)

    other = _get_auth_header(await _create_second_user(client))
    others_id = await _new_account(client, other, "Theirs")
    unseen = await _set_up(client, headers, connection, {"external_account_id": "ACT-1", "account_id": others_id})
    assert unseen.status_code == 404

    grouped = await _set_up(client, headers, connection, {"external_account_id": "ACT-1", "account_id": group_account_id})
    assert grouped.status_code == 403

    assert (await client.get(f"/bank-sync/connections/{connection.id}/setup", headers=other)).status_code == 404
    assert (await _set_up(client, other, connection, _new("ACT-1", "Mine", "savings"))).status_code == 404


async def test_the_allowance_check_is_asked_once_for_every_new_account(client):
    """With room for two accounts and one held, creating two is refused whole and creating one is allowed"""
    headers, user_id = await _sign_up(client)
    await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    asked = install_check(maximum=2)
    savings, loan = _new("ACT-1", "Rainy Day", "savings"), _new("ACT-2", "Car Loan", "loan")

    refused = await _set_up(client, headers, connection, savings, loan)
    assert (refused.status_code, refused.json()["detail"]) == (403, ALLOWANCE_REASON)
    assert [(request.held, request.adding) for request in asked if request.held is not None] == [(1, 2)]
    assert (await _stored())[0] == 1

    assert (await _set_up(client, headers, connection, savings)).status_code == 200


@pytest.mark.parametrize(
    ("account_type", "bank_balance", "starts_at"),
    [
        ("loan", 900000, -900000),
        ("loan", -900000, -900000),
        ("investment", -2500, -2500),
        ("vehicle", 900000, 900000),
        ("property", -1, 0),
        ("investment", None, 0),
    ],
)
async def test_a_manual_account_starts_from_the_banks_balance(client, account_type, bank_balance, starts_at):
    """A debt is owed whichever sign the bank gives it, an overdrawn account stays overdrawn, and a property is never worth less than zero

    With no balance from the bank, the account starts at zero
    """
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    await _change_bank_account(connection, "ACT-1", balance=bank_balance)

    saved = await _set_up(client, headers, connection, _new("ACT-1", "Manual", account_type))

    assert saved.status_code == 200, saved.text
    [account] = (await client.get("/accounts", headers=headers)).json()
    assert account["current_balance"] == starts_at


async def test_linking_more_accounts_takes_no_more_reads_of_the_users_accounts(client):
    """Linking ten accounts runs as many SELECTs as linking two, so a user with many accounts isn't held up"""
    headers, user_id = await _sign_up(client)
    counts = []
    for batch, size in enumerate((2, 10)):
        external_ids = [f"ACT-{batch}-{index}" for index in range(size)]
        account_ids = [await _new_account(client, headers, external_id) for external_id in external_ids]
        connection = await _commit_listed_connection(user_id, *external_ids, discovered_at=datetime.now(UTC))
        rows = [
            {"external_account_id": external_id, "account_id": account_id}
            for external_id, account_id in zip(external_ids, account_ids, strict=True)
        ]
        with _recorded_statements() as statements:
            response = await _set_up(client, headers, connection, *rows)
        assert response.status_code == 200, response.text
        counts.append(sum(statement.startswith("SELECT") for statement in statements))

    assert counts[0] == counts[1]


async def test_opening_the_table_asks_for_a_fresh_listing_once_the_last_is_an_hour_old(client):
    """A bank added at the provider since then shows without waiting for the daily sync"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW - timedelta(hours=2))
    async with TestSession() as session:
        session.add(_build_external_account(connection, "ACT-2"))
        await session.commit()

    setup = await _read_setup(client, headers, connection)

    assert setup["discovery_pending"] is True
    assert len(setup["bank_accounts"]) == 2
    assert [(kind, discovers) for kind, _, discovers in await _queued_jobs()] == [("retry", True)]


async def test_a_save_past_the_institution_limit_is_refused_whole_counting_its_own_rows(client, monkeypatch):
    """With room for one institution, two at Harbour Bank link together, while one more at Lakeside is refused with all of them

    A mortgage at Lakeside takes no link, so the limit never counts it
    """
    monkeypatch.setattr(availability, "get_institution_limit", lambda _user_id, _provider: 1)
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", discovered_at=_NOW)
    await _change_bank_account(connection, "ACT-3", institution_key="lakeside", institution_name="Lakeside", name="Lake")
    harbour = [_new("ACT-1", "Rainy Day", "savings"), _new("ACT-2", "Visa", "credit_card")]

    refused = await _set_up(client, headers, connection, *harbour, _new("ACT-3", "Lake", "savings"))
    assert (refused.status_code, refused.json()["detail"]) == (
        403,
        "Linking Lake would go over your limit of 1 institution for Fake Bank",
    )
    assert await _stored() == (0, 0, 0, 0)

    assert (await _set_up(client, headers, connection, *harbour, _new("ACT-3", "Lake Home", "mortgage"))).status_code == 200


@pytest.mark.parametrize(
    ("fields", "is_archived", "detail"),
    [
        ({}, True, "Everyday is archived, so it can't be linked to a bank"),
        ({"account_type": "investment"}, False, "Everyday is of a type that can't be linked to a bank yet"),
    ],
    ids=["archived", "investment"],
)
async def test_an_account_no_bank_account_can_feed_is_refused(client, fields, is_archived, detail):
    """An archived account takes no new transactions, and bank sync doesn't take an investment account"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday", **fields)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    async with TestSession() as session:
        await session.execute(update(Account).where(Account.id == uuid.UUID(everyday_id)).values(is_archived=is_archived))
        await session.commit()

    refused = await _set_up(client, headers, connection, {"external_account_id": "ACT-1", "account_id": everyday_id})

    assert (refused.status_code, refused.json()["detail"]) == (422, detail)
    assert (await _stored())[1] == 0


async def test_a_bank_account_an_account_follows_makes_no_manual_one(client):
    """A loan takes no link, so only this refusal stops a second account for the bank account Everyday already follows"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    await _commit_link(everyday_id, connection, external_account_id="ACT-1")

    refused = await _set_up(client, headers, connection, _new("ACT-1", "Car Loan", "loan"))

    assert (refused.status_code, refused.json()["detail"]) == (409, "Everyday Chequing is already linked to Everyday")
    assert (await _stored())[0] == 1


async def test_accounts_in_a_currency_the_user_may_not_add_to_are_refused(client):
    """With other currencies refused, a US bank account neither makes an account nor links to the read-only US one

    A currency the app doesn't hold is refused by the bank account's name, and one in the user's main currency is open
    """
    headers, user_id = await _sign_up(client)
    travel_id = await _new_account(client, headers, "Travel", currency="USD")
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", discovered_at=_NOW)
    await _change_bank_account(connection, "ACT-1", currency="USD")
    await _change_bank_account(connection, "ACT-2", currency="XTS")
    refuse_other_currencies()

    for row in (_new("ACT-1", "Holiday", "savings"), {"external_account_id": "ACT-1", "account_id": travel_id}):
        refused = await _set_up(client, headers, connection, row)
        assert (refused.status_code, refused.json()["detail"]) == (403, ALLOWANCE_REASON)

    listed = {bank_account["external_id"]: bank_account for bank_account in (await _read_setup(client, headers, connection))["bank_accounts"]}
    assert {external_id: bank_account["create_refusal"] for external_id, bank_account in listed.items()} == {
        "ACT-1": ALLOWANCE_REASON,
        "ACT-2": "No account can be in XTS.",
        "ACT-3": None,
    }

    unknown = await _set_up(client, headers, connection, _new("ACT-2", "Test", "savings"))
    assert (unknown.status_code, unknown.json()["detail"]) == (422, "Everyday Chequing is in a currency no account can be in")
    assert (await _stored())[:2] == (1, 0)


async def test_a_connection_its_provider_rejected_sets_nothing_up(client):
    """Neither the list nor a save works until the user reconnects"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    async with TestSession() as session:
        await session.execute(update(BankConnection).values(credential_rejected_at=_NOW))
        await session.commit()

    assert (await client.get(f"/bank-sync/connections/{connection.id}/setup", headers=headers)).status_code == 409
    assert (await _set_up(client, headers, connection, _new("ACT-1", "Home Loan", "mortgage"))).status_code == 409
    assert await _stored() == (0, 0, 0, 0)


async def test_a_save_of_manual_accounts_alone_imports_nothing_and_tells_other_devices(client):
    """Nothing was linked, so no import is queued, while the new account still marks the user's cache changed"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)

    with _recorded_statements() as statements:
        response = await _set_up(client, headers, connection, _new("ACT-1", "Home Loan", "mortgage"))

    assert response.status_code == 200, response.text
    assert await _queued_jobs() == []
    assert any("user_cache_states" in statement for statement in statements if not statement.startswith("SELECT"))


async def test_the_list_ends_on_the_users_own_day_and_names_the_latest_transaction_up_to_it(client, pin_clock):
    """At 10:00 PM on October 4 in Toronto it is already October 5 in UTC, and a transaction dated then isn't the latest yet"""
    pin_clock(datetime(2026, 10, 5, 2, 0, tzinfo=UTC), account_setup, links)
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    await _record_ledger(client, headers, everyday_id, ("2026-09-01", 100), ("2026-09-20", 100), ("2026-10-05", 100))
    holiday_id = await _new_account(client, headers, "Holiday")
    await _record_ledger(client, headers, holiday_id, ("2026-10-04", 100))
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)

    setup = await _read_setup(client, headers, connection)

    assert setup["latest_start_date"] == "2026-10-04"
    assert setup["latest_transaction_dates"] == {everyday_id: "2026-09-20", holiday_id: "2026-10-04"}
    assert setup["accounts_with_later_transactions"] == [everyday_id]


async def test_a_bank_account_two_connections_list_is_set_up_once(client):
    """A mortgage made through one connection is left out of the other's list, and a save there is refused by name"""
    headers, user_id = await _sign_up(client)
    first = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    second = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    row = _new("ACT-1", "Home Loan", "mortgage")
    assert (await _set_up(client, headers, first, row)).status_code == 200

    assert (await _read_setup(client, headers, second))["bank_accounts"] == []
    repeated = await _set_up(client, headers, second, row)
    assert (repeated.status_code, repeated.json()["detail"]) == (409, "Everyday Chequing is already set up as Home Loan")


async def test_linking_again_never_waits_for_the_accounts_ended_links(client):
    """A decision locks an account's links before the account, so a save waiting for those links while holding the account would deadlock"""
    headers, user_id = await _sign_up(client)
    everyday_id = await _new_account(client, headers, "Everyday")
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    async with TestSession() as session:
        session.add(_build_unlinked_link(await session.get(Account, uuid.UUID(everyday_id))))
        await session.commit()

    async with asyncio.timeout(10), TestSession() as holder:
        await holder.execute(select(BankAccountLink.id).with_for_update())
        response = await _set_up(client, headers, connection, {"external_account_id": "ACT-1", "account_id": everyday_id})

    assert response.status_code == 200, response.text
