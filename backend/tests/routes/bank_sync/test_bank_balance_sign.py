"""Reading a credit card's bank balance with the opposite sign when its bank gives what's owed as positive

The ledger keeps what a card owes as a negative balance, and banks differ on the sign they send. The
user sets, per linked card, whether its bank sends what's owed as positive. Off, the bank's balance
is compared as sent. On, the balance shown, the difference and the match offered all follow the
opposite sign. Only a credit card can be set
"""

import pytest

from app.services.bank_sync import account_link
from tests.routes.support.balance_match_helpers import _NOW, _Everyday, _linked_everyday
from tests.routes.support.bank_sync_helpers import (
    _commit_other_users_account,
    _commit_review_item,
    _link,
    _new_account,
    _new_group_account,
    _sign_up,
)
from tests.routes.support.query_helpers import _recorded_statements, _writes

_ONLY_A_CARD = "Only a credit card's bank balance can be read the other way round"

# The ledger owes 300.00 on the card. The bank sends 320.00 for what it is owed, as a positive balance
_CARD_LEDGER = ("2026-09-15", -30000)
_OWES_AS_POSITIVE = {"balance": 32000, "available_balance": 68000}


@pytest.fixture(autouse=True)
def _pinned_now(pin_clock):
    """Pin the time the account link route describes the link at"""
    pin_clock(_NOW, account_link)


async def _linked_card(client, *, bank: dict | None = None, **link_values) -> _Everyday:
    """Sign up and link an Everyday credit card that owes 300.00 in the ledger, with a bank that sends 320.00 as positive"""
    return await _linked_everyday(
        client, _CARD_LEDGER, account_kind="revolving", account_type="credit_card", bank=bank or _OWES_AS_POSITIVE, **link_values
    )


async def _read_status(client, card: _Everyday) -> dict:
    """Read the card's bank link through the route"""
    response = await client.get(f"/accounts/{card.account_id}/bank-link", headers=card.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _set_sign(client, card: _Everyday, value: bool):
    """Set whether the card's bank gives what's owed as positive, through the route"""
    return await client.patch(f"/accounts/{card.account_id}/bank-link", json={"bank_reports_owed_as_positive": value}, headers=card.headers)


async def test_a_cards_bank_balance_is_compared_as_sent_until_the_user_sets_the_sign(client):
    """Fake Bank sends 320.00 for a card the ledger owes 300.00 on, so the balances differ by 620.00 as sent"""
    card = await _linked_card(client)

    status = await _read_status(client, card)

    assert status["link"]["bank_reports_owed_as_positive"] is False
    assert (status["balance"]["amount"], status["balance"]["difference"]) == (32000, -62000)


async def test_setting_the_sign_reads_the_banks_balance_the_other_way_round(client):
    """Read with the opposite sign, Fake Bank's 320.00 is 320.00 owed, so the ledger is 20.00 above it

    The available balance isn't an amount owed, so it stays as sent. Turning the setting off
    restores the balance as sent
    """
    card = await _linked_card(client)

    on = await _set_sign(client, card, True)
    off = await _set_sign(client, card, False)

    assert on.status_code == 200, on.text
    assert on.json()["link"]["bank_reports_owed_as_positive"] is True
    balance = on.json()["balance"]
    assert (balance["amount"], balance["available"], balance["ledger_balance"], balance["difference"]) == (-32000, 68000, -30000, 2000)
    assert off.json()["link"]["bank_reports_owed_as_positive"] is False
    assert (off.json()["balance"]["amount"], off.json()["balance"]["difference"]) == (32000, -62000)


async def test_the_setting_is_kept_and_read_back_from_the_link_listing(client):
    """The user sets it once, and every later read of the account's link and the link list shows it set"""
    card = await _linked_card(client)

    await _set_sign(client, card, True)
    status = await _read_status(client, card)
    listed = await client.get("/bank-sync/links", headers=card.headers)

    assert status["link"]["bank_reports_owed_as_positive"] is True
    assert status["balance"]["amount"] == -32000
    assert [link["bank_reports_owed_as_positive"] for link in listed.json()] == [True]


async def test_setting_what_is_already_set_changes_nothing(client):
    """Sending the value the link already has is answered with the status and writes nothing"""
    card = await _linked_card(client, bank_reports_owed_as_positive=True)

    with client.expecting_no_change(), _recorded_statements() as statements:
        same = await _set_sign(client, card, True)

    assert same.status_code == 200, same.text
    assert same.json()["balance"]["amount"] == -32000
    assert _writes(statements) == []


async def test_a_new_link_after_unlinking_starts_with_the_sign_as_sent(client):
    """The user marked the card's bank, unlinked the card and linked it again, and the new link carries no mark"""
    card = await _linked_card(client, bank_reports_owed_as_positive=True)
    unlinked = await client.delete(f"/accounts/{card.account_id}/bank-link", headers=card.headers)

    relinked = await _link(client, card.headers, card.account_id, card.link.connection_id)

    assert unlinked.status_code == 200, unlinked.text
    assert relinked.status_code == 201, relinked.text
    assert (await _read_status(client, card))["link"]["bank_reports_owed_as_positive"] is False


async def test_a_balance_that_cant_be_read_exactly_stays_unreadable_when_the_sign_is_set(client):
    """A balance the currency can't hold has no amount to turn round, so it still isn't compared"""
    card = await _linked_card(client, bank={"balance": None}, bank_reports_owed_as_positive=True)

    balance = (await _read_status(client, card))["balance"]

    assert (balance["amount"], balance["difference"]) == (None, None)


@pytest.mark.parametrize(
    ("bank_reports_owed_as_positive", "bank_balance"),
    [pytest.param(True, 32000, id="set-and-sent-positive"), pytest.param(False, -32000, id="unset-and-sent-negative")],
)
async def test_the_offered_match_follows_the_balance_as_read(client, bank_reports_owed_as_positive, bank_balance):
    """The ledger owes 300.00 and the bank holds 320.00 owed, sent either way round, and 3 October's 4.50 coffee waits

    Both give the same offer, 20.00 more owed less the 4.50 the coffee will take off the ledger
    """
    card = await _linked_card(client, bank={"balance": bank_balance}, bank_reports_owed_as_positive=bank_reports_owed_as_positive)
    await _commit_review_item(card.account_id, "TRN-coffee", observed_amount=-450)

    status = await _read_status(client, card)

    assert status["balance"]["difference"] == 2000
    assert status["balance_match"]["amount"] == -1550
    assert status["balance_match"]["waiting_amount"] == -450


async def test_recording_the_offered_match_closes_the_gap_when_the_sign_is_set(client):
    """The offer made from the balance as read brings the ledger to the 320.00 the bank holds owed"""
    card = await _linked_card(client, bank_reports_owed_as_positive=True)
    offered = (await _read_status(client, card))["balance_match"]

    recorded = await client.post(
        f"/accounts/{card.account_id}/bank-link/balance-match", json={"offered_amount": offered["amount"]}, headers=card.headers
    )

    assert offered["amount"] == -2000
    assert recorded.status_code == 200, recorded.text
    assert (recorded.json()["balance"]["ledger_balance"], recorded.json()["balance"]["difference"]) == (-32000, 0)


@pytest.mark.parametrize(
    ("account_kind", "account_type"),
    [("asset", "checking"), ("revolving", "line_of_credit"), ("amortizing", "loan")],
    ids=["checking", "line-of-credit", "loan"],
)
async def test_only_a_credit_cards_bank_balance_can_be_read_the_other_way_round(client, account_kind, account_type):
    """Everyday is a checking account, a line of credit or a loan here, and the user can't set the sign for any of them"""
    everyday = await _linked_everyday(client, ("2026-09-15", 130000), account_kind=account_kind, account_type=account_type)

    refused = await _set_sign(client, everyday, True)

    assert (refused.status_code, refused.json()["detail"]) == (422, _ONLY_A_CARD)
    assert (await _read_status(client, everyday))["link"]["bank_reports_owed_as_positive"] is False


async def test_setting_the_sign_for_an_unlinked_account_a_group_account_or_another_users_account_is_refused(client):
    """Savings isn't linked, Joint is someone else's shared with the user, and Theirs is another user's"""
    headers, _ = await _sign_up(client)
    savings_id = await _new_account(client, headers, "Savings")
    joint_id = await _new_group_account(client, headers)
    theirs = await _commit_other_users_account()
    refusals = [
        (savings_id, 404, "This account is not linked to a bank"),
        (joint_id, 403, "Accounts shared with a group can't be linked to a bank yet"),
        (str(theirs.id), 404, "Account not found"),
    ]

    for account_id, status_code, detail in refusals:
        response = await client.patch(f"/accounts/{account_id}/bank-link", json={"bank_reports_owed_as_positive": True}, headers=headers)

        assert response.status_code == status_code, response.text
        assert response.json()["detail"] == detail


async def test_a_body_without_a_setting_is_refused(client):
    """A body that leaves the setting out says nothing about which way to read the balance, so the link keeps it"""
    card = await _linked_card(client)

    refused = await client.patch(f"/accounts/{card.account_id}/bank-link", json={}, headers=card.headers)

    assert refused.status_code == 422, refused.text
    assert (await _read_status(client, card))["link"]["bank_reports_owed_as_positive"] is False
