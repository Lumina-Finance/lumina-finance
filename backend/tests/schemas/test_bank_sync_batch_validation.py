"""The two saves covering many of a bank connection's accounts

Each bank account feeds one account and each account takes one adjustment, so a request naming either
twice is refused before anything is read, as is one with nothing in it or more than a save takes
"""

import uuid

import pytest
from pydantic import ValidationError

from app.schemas.bank_sync import MAX_SET_UP_ACCOUNTS, RecordConnectionBalanceMatchesRequest, SetUpAccountsRequest

_ACCOUNT_ID = str(uuid.uuid4())


def _link(external_id: str, account_id: str | None = None) -> dict:
    """Return the row linking a bank account to an account, one of its own unless given"""
    return {"external_account_id": external_id, "account_id": account_id or str(uuid.uuid4())}


def _create(name: str) -> dict:
    """Return the row creating a savings account of the given name"""
    return {"external_account_id": "ACT-1", "create": {"name": name, "account_type": "savings"}}


def _match(account_id: str | None = None) -> dict:
    """Return the match of one account, one of its own unless given"""
    return {"account_id": account_id or str(uuid.uuid4()), "offered_amount": 100}


@pytest.mark.parametrize(
    ("accounts", "message"),
    [
        ([], "at least 1 item"),
        ([_link(f"ACT-{index}") for index in range(MAX_SET_UP_ACCOUNTS + 1)], f"at most {MAX_SET_UP_ACCOUNTS} items"),
        ([_link("ACT-1"), _link("ACT-1")], "can be used once"),
        ([_link("ACT-1", _ACCOUNT_ID), _link("ACT-2", _ACCOUNT_ID)], "can be used once"),
        ([{"external_account_id": "ACT-1"}], "either an existing account or a new one"),
        ([_create("Rainy Day") | {"account_id": _ACCOUNT_ID}], "either an existing account or a new one"),
        ([_create("  ")], "at least 1 character"),
    ],
    ids=["empty", "too many", "bank account twice", "account twice", "no answer", "both answers", "blank name"],
)
def test_setting_up_accounts_refuses_a_request_that_makes_no_sense(accounts, message):
    """Each refusal says what is wrong"""
    with pytest.raises(ValidationError, match=message):
        SetUpAccountsRequest.model_validate({"start_date": "2026-09-01", "accounts": accounts})


@pytest.mark.parametrize(
    ("matches", "message"),
    [
        ([], "at least 1 item"),
        ([_match() for _ in range(MAX_SET_UP_ACCOUNTS + 1)], f"at most {MAX_SET_UP_ACCOUNTS} items"),
        ([_match(_ACCOUNT_ID), _match(_ACCOUNT_ID)], "can be matched once"),
    ],
    ids=["empty", "too many", "account twice"],
)
def test_matching_balances_refuses_a_request_that_makes_no_sense(matches, message):
    """Each refusal says what is wrong"""
    with pytest.raises(ValidationError, match=message):
        RecordConnectionBalanceMatchesRequest.model_validate({"matches": matches})


def test_both_saves_take_as_many_accounts_as_the_limit():
    """The limit itself is allowed"""
    accounts = [_link(f"ACT-{index}") for index in range(MAX_SET_UP_ACCOUNTS)]
    SetUpAccountsRequest.model_validate({"start_date": "2026-09-01", "accounts": accounts})
    RecordConnectionBalanceMatchesRequest.model_validate({"matches": [_match() for _ in range(MAX_SET_UP_ACCOUNTS)]})
