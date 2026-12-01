"""Every request that sets a transaction's notes holds them to one limit, so a note one door refuses cannot come in by another"""

import pytest
from annotated_types import MaxLen
from pydantic import BaseModel

from app.schemas.bank_review import AddReviewItemRequest, BulkAddReviewItemsRequest
from app.schemas.import_rule import MatchImportRuleRow
from app.schemas.import_run import JournalTransactionRow, TransactionImportStageRow
from app.schemas.limits import MAX_TRANSACTION_NOTES_LENGTH
from app.schemas.transaction import BulkUpdateTransactionsRequest, CreateTransactionRequest, UpdateTransactionRequest


def _max_length(model: type[BaseModel], field: str) -> int | None:
    """Return the longest value a field of a request accepts, or None when it has no bound"""
    bounds = [item.max_length for item in model.model_fields[field].metadata if isinstance(item, MaxLen)]
    return bounds[0] if bounds else None


def test_the_limit_is_five_hundred_characters():
    """The limit is a decision of the product, so a change to it is a decision rather than an edit"""
    assert MAX_TRANSACTION_NOTES_LENGTH == 500


@pytest.mark.parametrize(
    ("model", "field"),
    [
        pytest.param(CreateTransactionRequest, "notes", id="create-transaction"),
        pytest.param(UpdateTransactionRequest, "notes", id="update-transaction"),
        pytest.param(BulkUpdateTransactionsRequest, "notes", id="bulk-update"),
        pytest.param(AddReviewItemRequest, "notes", id="add-review-item"),
        pytest.param(BulkAddReviewItemsRequest, "notes", id="bulk-add-review-items"),
        pytest.param(TransactionImportStageRow, "notes", id="staged-import-row"),
        pytest.param(JournalTransactionRow, "notes", id="journal-import-row"),
        pytest.param(MatchImportRuleRow, "note", id="import-rule-match-row"),
    ],
)
def test_each_request_that_sets_notes_takes_the_same_limit(model, field):
    """Notes are refused past the shared limit by every request that carries them"""
    assert _max_length(model, field) == MAX_TRANSACTION_NOTES_LENGTH
