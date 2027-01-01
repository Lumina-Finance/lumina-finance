"""Matching the balances of every account linked through a connection in one save

The adjustment is the bank's balance less the account's and less what is still waiting for review, so the
balances agree once the waiting items are approved. Counting the waiting items twice, or reading a card's debt
as a credit, would leave the account wrong by that amount. The save is all or nothing
"""

import asyncio
import uuid
from datetime import date, datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, update

from app.models.bank_connection import BankAccountLink, BankConnection, BankExternalAccount, BankLinkState
from app.models.transaction import Transaction
from app.services.bank_sync import connection_balance_matches
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, refuse_other_currencies
from tests.routes.support.auth_helpers import _create_second_user, _get_auth_header
from tests.routes.support.balance_match_helpers import _BALANCE_AT, _IMPORT_START, _NOW
from tests.routes.support.bank_sync_helpers import (
    _commit_link,
    _commit_listed_connection,
    _commit_review_item,
    _new_account,
    _record_ledger,
    _sign_up,
)
from tests.routes.support.group_helpers import share_with_partner, shared_changed_at
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.support.query_helpers import _get_with_selects, _marks_accounts_last, _recorded_statements


async def _link_with_balance(client, headers, connection: BankConnection, external_id: str, name: str, balance: int | None, **fields) -> str:
    """Create an account, link it after its import and give its bank account a balance as of 3 October

    `link` in fields holds values for the link, and the rest go to the account

    Returns:
        The account's id
    """
    link_values = fields.pop("link", {})
    account_id = await _new_account(client, headers, name, **fields)
    link = await _commit_link(
        account_id, connection, external_id, **{"importing": False, "last_success_at": _NOW - timedelta(hours=1), **link_values}
    )
    async with TestSession() as session:
        await session.execute(update(BankAccountLink).where(BankAccountLink.id == link.id).values(import_start=_IMPORT_START))
        await session.execute(
            update(BankExternalAccount)
            .where(BankExternalAccount.connection_id == connection.id, BankExternalAccount.external_id == external_id)
            .values(balance=balance, balance_at=_BALANCE_AT)
        )
        await session.commit()
    return account_id


async def _wait_for_review(account_id: str, **amount) -> uuid.UUID:
    """Commit an item dated 2 October from the bank, the day before its balance, waiting for its first review"""
    return await _commit_review_item(account_id, observed_date=date(2026, 10, 2), **amount)


async def _read(client, headers, connection: BankConnection) -> dict[str, dict]:
    """Read the list through the route, by account id"""
    response = await client.get(f"/bank-sync/connections/{connection.id}/balance-matches", headers=headers)
    assert response.status_code == 200, response.text
    return {row["account_id"]: row for row in response.json()}


async def _record(client, headers, connection: BankConnection, *matches: dict):
    """Record matches through the route"""
    return await client.post(f"/bank-sync/connections/{connection.id}/balance-matches", json={"matches": list(matches)}, headers=headers)


async def _adjustments() -> dict[str, tuple[date, int]]:
    """Return the date and amount of the one balance match on each account that has one"""
    async with TestSession() as session:
        rows = await session.execute(
            select(Transaction.account_id, Transaction.dt, Transaction.amount).where(Transaction.notes.like("Matched to %"))
        )
        return {str(account_id): (dt, amount) for account_id, dt, amount in rows}


async def _signs() -> list[bool]:
    """Return whether each link reads its bank's balance as owed"""
    async with TestSession() as session:
        return list(await session.scalars(select(BankAccountLink.bank_reports_owed_as_positive)))


async def test_matching_two_accounts_leaves_out_what_is_waiting(client):
    """Everyday's bank has 1,000.00 with a 200.00 purchase waiting, so 1,200.00 is added. Savings holds 50.00 of its bank's 80.00

    Matching both dates each adjustment 31 May, the day before the import, and leaves nothing to match
    """
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100000)
    savings_id = await _link_with_balance(client, headers, connection, "ACT-2", "Savings", 8000, account_type="savings")
    await _record_ledger(client, headers, savings_id, ("2026-05-20", 5000))
    await _wait_for_review(everyday_id, observed_amount=-20000)

    rows = await _read(client, headers, connection)
    assert {
        account_id: (row["bank_balance"], row["ledger_balance"], row["waiting_amount"], row["amount"]) for account_id, row in rows.items()
    } == {everyday_id: (100000, 0, -20000, 120000), savings_id: (8000, 5000, 0, 3000)}

    with _recorded_statements() as statements:
        recorded = await _record(
            client,
            headers,
            connection,
            {"account_id": everyday_id, "offered_amount": 120000},
            {"account_id": savings_id, "offered_amount": 3000},
        )

    assert (recorded.status_code, recorded.json()) == (200, [])
    assert await _adjustments() == {everyday_id: (date(2026, 5, 31), 120000), savings_id: (date(2026, 5, 31), 3000)}
    assert _marks_accounts_last(statements), "the user's other devices read the new balances"


async def test_matching_a_shared_account_refreshes_it_for_the_partner(client):
    """Matching Everyday, which the partner can read, moves the marker their app checks"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100000)
    partner_headers = await share_with_partner(client, headers, everyday_id)
    before = await shared_changed_at(client, partner_headers)

    recorded = await _record(client, headers, connection, {"account_id": everyday_id, "offered_amount": 100000})

    assert recorded.status_code == 200, recorded.text
    assert await shared_changed_at(client, partner_headers) != before


async def test_accounts_that_cant_be_matched_are_listed_with_the_reason_beside_one_that_can(client):
    """One still importing, one whose bank gave no balance and one waiting on an unreadable amount hold back only themselves

    An account that already matches its bank is left out
    """
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", "ACT-3", "ACT-4", "ACT-5", discovered_at=_NOW)
    importing_id = await _link_with_balance(client, headers, connection, "ACT-1", "Importing", 100, link={"importing": True})
    silent_id = await _link_with_balance(client, headers, connection, "ACT-2", "Silent", None)
    unreadable_id = await _link_with_balance(client, headers, connection, "ACT-3", "Unreadable", 100)
    ready_id = await _link_with_balance(client, headers, connection, "ACT-4", "Ready", 100)
    await _link_with_balance(client, headers, connection, "ACT-5", "Settled", 0)
    await _wait_for_review(unreadable_id, observed_amount=None, raw_amount="-12.345")
    await _wait_for_review(unreadable_id, external_transaction_id="TRN-1002", observed_amount=-500)

    rows = await _read(client, headers, connection)

    assert {account_id: (row["blocked_reason"], row["amount"]) for account_id, row in rows.items()} == {
        importing_id: ("importing", None),
        silent_id: ("no_bank_balance", None),
        unreadable_id: ("unreadable_amount", None),
        ready_id: (None, 100),
    }
    assert (await _record(client, headers, connection, {"account_id": ready_id, "offered_amount": 100})).status_code == 200


@pytest.mark.parametrize(
    ("owed_as_positive", "ledger", "offered", "matched"),
    [(True, 0, -50000, -50000), (False, 0, 50000, 50000), (True, -50000, 0, None)],
    ids=["owed", "credit", "owed and already right"],
)
async def test_a_cards_positive_balance_needs_an_answer(client, owed_as_positive, ledger, offered, matched):
    """A bank sends 500.00 for a card. It is refused until the user says whether that is owed, and then matched by its answer

    When the account already owes 500.00, the answer alone closes the difference and nothing is adjusted
    """
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    card = {"account_type": "credit_card", "account_kind": "revolving"}
    card_id = await _link_with_balance(client, headers, connection, "ACT-1", "Visa", 50000, **card)
    if ledger:
        await _record_ledger(client, headers, card_id, ("2026-05-20", ledger))
    row = (await _read(client, headers, connection))[card_id]
    assert row["owed_sign_unanswered"] is True

    unanswered = await _record(client, headers, connection, {"account_id": card_id, "offered_amount": row["amount"]})
    assert (unanswered.status_code, unanswered.json()["detail"]) == (422, "Please say whether Visa's balance is owed or a credit")
    assert await _adjustments() == {}

    answered = await _record(
        client,
        headers,
        connection,
        {"account_id": card_id, "offered_amount": offered, "bank_reports_owed_as_positive": owed_as_positive},
    )

    assert (answered.status_code, answered.json()) == (200, [])
    assert await _adjustments() == ({} if matched is None else {card_id: (date(2026, 5, 31), matched)})


async def test_one_offer_that_moved_records_none(client):
    """Savings' bank balance changed after the list was read, so Everyday's match beside it isn't recorded either"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100000)
    savings_id = await _link_with_balance(client, headers, connection, "ACT-2", "Savings", 8000)

    refused = await _record(
        client,
        headers,
        connection,
        {"account_id": everyday_id, "offered_amount": 100000},
        {"account_id": savings_id, "offered_amount": 7000},
    )

    assert refused.status_code == 409
    assert refused.json()["detail"] == "The difference for Savings has changed. Please check the new amounts and try again"
    assert await _adjustments() == {}


async def test_a_repeated_save_records_nothing_more(client):
    """The answer to the first save was lost and the user confirms again, so the offer is gone and refused"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100000)
    match = {"account_id": everyday_id, "offered_amount": 100000}
    assert (await _record(client, headers, connection, match)).status_code == 200

    assert (await _record(client, headers, connection, match)).status_code == 409
    assert await _adjustments() == {everyday_id: (date(2026, 5, 31), 100000)}


async def test_only_accounts_linked_through_the_users_own_connection_are_matched(client):
    """An account linked through another connection isn't found through this one, and another user finds no connection"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    elsewhere = await _commit_listed_connection(user_id, "ACT-2", discovered_at=_NOW)
    account_id = await _link_with_balance(client, headers, elsewhere, "ACT-2", "Elsewhere", 100)
    match = {"account_id": account_id, "offered_amount": 100}

    assert (await _record(client, headers, connection, match)).status_code == 404

    other = _get_auth_header(await _create_second_user(client))
    assert (await client.get(f"/bank-sync/connections/{elsewhere.id}/balance-matches", headers=other)).status_code == 404
    assert (await _record(client, other, elsewhere, match)).status_code == 404
    assert await _adjustments() == {}


async def test_listing_more_accounts_runs_no_more_queries(client):
    """Six linked accounts are compared in as many SELECTs as two"""
    headers, user_id = await _sign_up(client)
    counts = []
    for batch, size in enumerate((2, 6)):
        external_ids = [f"ACT-{batch}-{index}" for index in range(size)]
        connection = await _commit_listed_connection(user_id, *external_ids, discovered_at=datetime.now(_NOW.tzinfo))
        for external_id in external_ids:
            await _link_with_balance(client, headers, connection, external_id, external_id, 100)
        rows, selects = await _get_with_selects(client, f"/bank-sync/connections/{connection.id}/balance-matches", headers)
        assert len(rows) == size
        counts.append(len(selects))

    assert counts[0] == counts[1]


async def test_balances_as_of_different_days_are_each_compared_with_their_own_day(client):
    """Everyday's bank balance is from 19 May and Savings' from October, so only Savings counts the 20.00 each spent on 20 May"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 10000)
    savings_id = await _link_with_balance(client, headers, connection, "ACT-2", "Savings", 10000)
    async with TestSession() as session:
        await session.execute(
            update(BankExternalAccount)
            .where(BankExternalAccount.external_id == "ACT-1")
            .values(balance_at=_BALANCE_AT.replace(month=5, day=19))
        )
        await session.commit()
    for account_id in (everyday_id, savings_id):
        await _record_ledger(client, headers, account_id, ("2026-05-10", 5000), ("2026-05-20", -2000))

    rows = await _read(client, headers, connection)

    assert {account_id: (row["ledger_balance"], row["amount"]) for account_id, row in rows.items()} == {
        everyday_id: (5000, 5000),
        savings_id: (3000, 7000),
    }


async def test_only_accounts_following_a_bank_account_now_are_listed(client):
    """An account waiting for its bank account to be chosen again has no balance to match"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100, link={"state": BankLinkState.CHOOSE_ACCOUNT})

    assert await _read(client, headers, connection) == {}


@pytest.mark.parametrize(
    ("balance", "link", "asks"),
    [
        (50000, {}, True),
        (-50000, {}, False),
        (50000, {"importing": True}, False),
        (-50000, {"bank_reports_owed_as_positive": True}, False),
    ],
    ids=["positive", "negative", "still importing", "a credit on a card already answered"],
)
async def test_a_card_is_asked_about_only_while_its_positive_balance_is_unexplained(client, balance, link, asks):
    """A bank sending what is owed as negative needs no answer, and neither does a card that can't be matched yet or was answered before"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    card = {"account_type": "credit_card", "account_kind": "revolving"}
    card_id = await _link_with_balance(client, headers, connection, "ACT-1", "Visa", balance, link=link, **card)

    assert (await _read(client, headers, connection))[card_id]["owed_sign_unanswered"] is asks


async def test_an_answer_about_an_account_that_isnt_a_card_is_refused(client):
    """Reading Everyday's balance as owed would turn every balance its bank sends around"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100)

    refused = await _record(
        client, headers, connection, {"account_id": everyday_id, "offered_amount": -100, "bank_reports_owed_as_positive": True}
    )

    assert refused.status_code == 422
    assert await _adjustments() == {}
    assert await _signs() == [False]


@pytest.mark.parametrize("fails_late", [False, True], ids=["an offer moved", "the second adjustment fails"])
async def test_a_refused_save_keeps_every_record(client, monkeypatch, fails_late):
    """Visa's answer and both adjustments go together, so a refusal before or between the adjustments keeps none of them"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", "ACT-2", discovered_at=_NOW)
    card = {"account_type": "credit_card", "account_kind": "revolving"}
    card_id = await _link_with_balance(client, headers, connection, "ACT-1", "Visa", 50000, **card)
    savings_id = await _link_with_balance(client, headers, connection, "ACT-2", "Savings", 8000)
    add = connection_balance_matches.add_balance_adjustment
    added = []

    async def add_once(*args, **kwargs):
        """Record the first adjustment and refuse the second"""
        if added:
            raise HTTPException(status_code=409)
        added.append(await add(*args, **kwargs))

    if fails_late:
        monkeypatch.setattr(connection_balance_matches, "add_balance_adjustment", add_once)

    refused = await _record(
        client,
        headers,
        connection,
        {"account_id": card_id, "offered_amount": -50000, "bank_reports_owed_as_positive": True},
        {"account_id": savings_id, "offered_amount": 8000 if fails_late else 7000},
    )

    assert (refused.status_code, len(added)) == (409, int(fails_late))
    assert await _adjustments() == {}
    assert await _signs() == [False, False]


async def test_two_saves_at_once_record_one_adjustment(client):
    """Two tabs confirming together add 1,000.00 once, since the second waits for the first and finds its offer gone"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    everyday_id = await _link_with_balance(client, headers, connection, "ACT-1", "Everyday", 100000)
    match = {"account_id": everyday_id, "offered_amount": 100000}

    requests: list[asyncio.Task] = []
    try:
        async with asyncio.timeout(10), TestSession() as holder:
            await holder.execute(select(BankConnection.id).with_for_update())
            holder_pid = await holder.scalar(select(func.pg_backend_pid()))
            requests += [asyncio.create_task(_record(client, headers, connection, match)) for _ in range(2)]
            await _wait_until_waiting_on(holder_pid, asyncio.gather(*requests), waiters=2)
            await holder.commit()
            answers = await asyncio.gather(*requests)
    finally:
        await _cancel_unfinished(requests)

    assert sorted(answer.status_code for answer in answers) == [200, 409]
    async with TestSession() as session:
        assert list(await session.scalars(select(Transaction.amount).where(Transaction.notes.like("Matched to %")))) == [100000]


async def test_a_read_only_account_is_listed_as_blocked_and_refused(client):
    """An account whose currency the installed check refuses can't take an adjustment, so it holds back only itself"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    travel_id = await _link_with_balance(client, headers, connection, "ACT-1", "Travel", 100, currency="USD")
    refuse_other_currencies()

    row = (await _read(client, headers, connection))[travel_id]
    assert (row["blocked_reason"], row["amount"]) == ("read_only", None)

    refused = await _record(client, headers, connection, {"account_id": travel_id, "offered_amount": 100})

    assert (refused.status_code, refused.json()["detail"]) == (403, ALLOWANCE_REASON)
    assert await _adjustments() == {}


async def test_a_read_only_account_that_already_matches_is_left_out(client):
    """There is nothing to match on it, so it isn't listed as blocked"""
    headers, user_id = await _sign_up(client)
    connection = await _commit_listed_connection(user_id, "ACT-1", discovered_at=_NOW)
    await _link_with_balance(client, headers, connection, "ACT-1", "Travel", 0, currency="USD")
    refuse_other_currencies()

    assert await _read(client, headers, connection) == {}
