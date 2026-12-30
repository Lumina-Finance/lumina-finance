"""Every request that saves a split's parts holds them to the same twenty, so one door can't take more than another"""

import uuid

import pytest
from pydantic import ValidationError

from app.schemas.bank_review import AcceptBankChangeRequest, AddReviewItemRequest, RestoreBankValueRequest
from app.schemas.transaction import CreateTransactionRequest, UpdateTransactionRequest

_CREATE_TRANSACTION = {
    "account_id": str(uuid.uuid4()),
    "category_id": str(uuid.uuid4()),
    "merchant_id": str(uuid.uuid4()),
    "dt": "2026-03-15",
    "amount": -5000,
    "currency": "CAD",
}

# The item under review supplies the account and currency
_ADD_REVIEW_ITEM = {key: value for key, value in _CREATE_TRANSACTION.items() if key not in ("account_id", "currency")}


def _parts(count: int) -> list[dict]:
    """Return this many parts of a cent each"""
    return [{"category_id": str(uuid.uuid4()), "merchant_id": str(uuid.uuid4()), "amount": -1} for _ in range(count)]


@pytest.mark.parametrize(
    ("model", "fields"),
    [
        pytest.param(CreateTransactionRequest, _CREATE_TRANSACTION, id="create-transaction"),
        pytest.param(UpdateTransactionRequest, {}, id="update-transaction"),
        pytest.param(AddReviewItemRequest, _ADD_REVIEW_ITEM, id="add-review-item"),
        pytest.param(AcceptBankChangeRequest, {}, id="accept-bank-change"),
        pytest.param(RestoreBankValueRequest, {"field": "amount"}, id="restore-bank-value"),
    ],
)
def test_each_request_that_saves_parts_takes_twenty_and_refuses_twenty_one(model, fields):
    """Twenty parts are read, and one more is refused as too many on the parts"""
    assert len(model.model_validate({**fields, "parts": _parts(20)}).parts) == 20

    with pytest.raises(ValidationError) as refused:
        model.model_validate({**fields, "parts": _parts(21)})

    assert [(error["loc"], error["type"]) for error in refused.value.errors()] == [(("parts",), "too_long")]
