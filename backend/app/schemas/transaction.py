"""Transaction schemas"""

import enum
import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field, ValidationInfo, field_validator, model_validator

from app.models.base import TransferCounterpartyScope
from app.schemas.bank_sync import TransactionBankSource
from app.schemas.fx import FxStatus
from app.schemas.import_run import MAX_IMPORT_TAGS_PER_ROW
from app.schemas.limits import MAX_FX_RATE, MAX_LISTED_IDS, MAX_TRANSACTION_NOTES_LENGTH, EnteredAmount
from app.schemas.request_model import RequestModel
from app.utils.date_window import WindowDate

# Transactions one bulk edit or bulk delete may carry, matching the import mapping cap, since each
# bounds an id list a single request checks row by row against the database. The list loads 15 rows
# at a time and a selection is built from rows already loaded, so reaching this takes roughly 67
# pages of scrolling
MAX_BULK_UPDATE_TRANSACTIONS = 1_000

# A split needs two parts to say anything one transaction can't. Twenty covers a long receipt while
# keeping one split to a handful of rows in the list
MIN_SPLIT_PARTS = 2
MAX_SPLIT_PARTS = 20


class TopCategorySpend(BaseModel):
    """One row in the top-categories breakdown."""

    category_id: uuid.UUID
    category_name: str
    total: int


class DailyCashFlow(BaseModel):
    """Inflow and outflow totals for one cash-flow chart period."""

    date: date
    end_date: date
    inflow: int
    outflow: int


class OutlierTransaction(BaseModel):
    """A transaction surfaced as one of the period's largest single outflows."""

    id: uuid.UUID
    merchant_name: str | None
    notes: str | None
    amount: int
    currency: str
    dt: date


class TransactionsOverview(BaseModel):
    """Aggregated metrics for the transactions page header

    Nullable fields signal "no data for this period" — the frontend can
    show a placeholder instead of rendering empty charts
    """

    total_inflow: int | None
    total_outflow: int | None
    net_flow_fx_status: FxStatus = Field(default_factory=FxStatus)
    top_categories: list[TopCategorySpend] | None
    top_categories_fx_status: FxStatus = Field(default_factory=FxStatus)
    daily_cash_flow: list[DailyCashFlow] | None
    daily_cash_flow_fx_status: FxStatus = Field(default_factory=FxStatus)
    outliers: list[OutlierTransaction] | None
    outliers_fx_status: FxStatus = Field(default_factory=FxStatus)


class TransactionTagSummary(BaseModel):
    """Tag summary embedded in transaction responses."""

    id: uuid.UUID
    group_id: uuid.UUID | None
    name: str


class TransactionResponse(BaseModel):
    """Transaction returned by list and detail endpoints."""

    id: uuid.UUID
    created_by_user_id: uuid.UUID
    account_id: uuid.UUID
    dt: date
    merchant_id: uuid.UUID | None
    merchant_name: str | None = None
    category_id: uuid.UUID
    amount: int
    account_amount: int | None = None
    base_currency_amount: int | None = None

    # The installed check's sentence when the amount above is null because converting it was refused
    withheld_reason: str | None = None
    currency: str
    fx_rate: float | None
    notes: str | None

    # Where the counterparty of a transfer sits. Both null on anything recorded before the columns existed
    counterparty_account_id: uuid.UUID | None = None
    counterparty_account_scope: TransferCounterpartyScope | None = None

    # The expense this transaction refunds, and the refunds recorded against it. A link changes no
    # total, so these only say which transactions belong together
    refund_of_transaction_id: uuid.UUID | None = None
    refund_transaction_ids: list[uuid.UUID] = []

    # How much of an expense its refunds already give back, in its own currency. Set on the expenses
    # offered as link candidates only, so a picker can tell what one more refund would leave room for
    refunded_amount: int | None = None
    created_at: datetime
    updated_at: datetime
    tag_ids: list[uuid.UUID] = []
    tags: list[TransactionTagSummary] = []

    # Where a bank-imported transaction came from, null on a manual one
    bank_source: TransactionBankSource | None = None

    # A split transaction holds its parts, in the order the user entered them, and counts in no total.
    # A part names the split transaction it belongs to and its place among the parts
    is_split: bool = False
    parts: list[TransactionResponse] = []
    split_parent_id: uuid.UUID | None = None
    split_position: int | None = None

    model_config = {"from_attributes": True}


class RefundLinkCandidateResponse(TransactionResponse):
    """A transaction offered by the refund link picker, with why it is a likely match"""

    # Paid to or from the open transaction's own merchant. A merchant the app ships, such as Myself
    # or Unknown, names no shop, so it never matches
    same_merchant: bool = False

    # Exactly what is left to refund: on an expense's picker the refund's amount equals what the
    # expense has left, and on a refund's picker the expense has exactly the refund's amount left
    exact_amount: bool = False


class LinkRefundRequest(RequestModel):
    """Link an existing transaction as the refund of an expense."""

    original_transaction_id: uuid.UUID


class TransactionPartEntry(RequestModel):
    """One part of a split transaction, as the user enters it

    A part shares its split transaction's account, date and currency, so it names none of them
    """

    # An existing part this entry keeps, so its refund links stay with it. Empty for a new part
    id: uuid.UUID | None = None
    category_id: uuid.UUID
    merchant_id: uuid.UUID
    amount: EnteredAmount
    notes: str | None = Field(None, max_length=MAX_TRANSACTION_NOTES_LENGTH)
    tag_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_LISTED_IDS)


class TransactionEntry(RequestModel):
    """The values a user enters for a new transaction, apart from its account, currency and FX rate"""

    dt: WindowDate
    category_id: uuid.UUID
    amount: EnteredAmount

    # Required, unlike the stored column, which stays nullable for the transactions written before
    # this rule and for the ones an import brings in without a merchant
    merchant_id: uuid.UUID
    notes: str | None = Field(None, max_length=MAX_TRANSACTION_NOTES_LENGTH)
    tag_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_LISTED_IDS)
    counterparty_account_id: uuid.UUID | None = None
    counterparty_account_scope: TransferCounterpartyScope | None = None

    # Saves the new transaction as the refund of this expense in the same request
    refund_of_transaction_id: uuid.UUID | None = None


class CreateTransactionRequest(TransactionEntry):
    """Create a new transaction for the authenticated user."""

    account_id: uuid.UUID
    currency: str = Field(min_length=3, max_length=3)
    fx_rate: float | None = Field(None, gt=0, le=MAX_FX_RATE)

    # Saves the new transaction split into these parts. Empty saves it unsplit
    parts: list[TransactionPartEntry] = Field(default=[], max_length=MAX_SPLIT_PARTS)


class UpdateTransactionRequest(RequestModel):
    """Partial update for a transaction."""

    account_id: uuid.UUID | None = None
    dt: WindowDate | None = None
    merchant_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    amount: EnteredAmount | None = None
    fx_rate: float | None = Field(None, gt=0, le=MAX_FX_RATE)
    notes: str | None = Field(None, max_length=MAX_TRANSACTION_NOTES_LENGTH)
    tag_ids: list[uuid.UUID] | None = Field(None, max_length=MAX_LISTED_IDS)
    counterparty_account_id: uuid.UUID | None = None
    counterparty_account_scope: TransferCounterpartyScope | None = None

    # Replaces the transaction's parts. Unsent leaves them as they are, and an empty list removes the
    # split, so the transaction counts again in the first part's category, merchant and tags
    parts: list[TransactionPartEntry] | None = Field(None, max_length=MAX_SPLIT_PARTS)


class TransferEnd(RequestModel):
    """One side of a transfer: an account tracked in this app, or outside it.

    Either end may answer outside, since this model does not know which end a row's own direction
    will make it. The bulk service refuses an end resolved as a row's own when it answers outside,
    since a row cannot sit outside this app itself.
    """

    scope: TransferCounterpartyScope
    account_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def check_account_agrees_with_scope(self) -> TransferEnd:
        """Reject an end whose account contradicts its scope.

        Raises:
            ValueError: A tracked scope names no account, or another scope names one
        """
        tracked = self.scope == TransferCounterpartyScope.TRACKED
        if tracked and self.account_id is None:
            raise ValueError("account_id is required when the scope is tracked")
        if not tracked and self.account_id is not None:
            raise ValueError("account_id is not allowed unless the scope is tracked")
        return self


class BulkDirectionChange(enum.StrEnum):
    """Which way a bulk edit turns a transaction, applied as the sign of its amount."""

    DEBIT = "debit"  # Money out, a negative amount
    CREDIT = "credit"  # Money in, a positive amount
    REVERSE = "reverse"  # The opposite of whatever each row already points, judged per row


# Fields a bulk edit may leave out but may never send as null. Most of them write a column that has
# no null, where sending one would reach the database as an integrity error, and a null merchant
# would take the merchant off a row the edit rules require to have one. Direction and
# transfer_direction are not columns of their own that a null could be written into, both writing
# the amount column instead, and are here because a null would still count as asked for and turn
# every row either of them reaches outward. Either transfer end is the same: a null end still
# counts as asked for and has no account or scope of its own to resolve
_BULK_UPDATE_NON_NULLABLE_FIELDS = (
    "account_id",
    "dt",
    "category_id",
    "merchant_id",
    "direction",
    "transfer_direction",
    "transfer_from",
    "transfer_to",
)


class BulkUpdateTransactionsRequest(RequestModel):
    """Set shared details on several transactions at once.

    A field left out is left alone on every transaction. That is why the service reads which fields
    the request carried rather than which are non-null: `notes` takes null as a real answer, meaning
    clear it.
    """

    transaction_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_BULK_UPDATE_TRANSACTIONS)
    account_id: uuid.UUID | None = None
    dt: WindowDate | None = None
    category_id: uuid.UUID | None = None
    merchant_id: uuid.UUID | None = None

    notes: str | None = Field(None, max_length=MAX_TRANSACTION_NOTES_LENGTH)

    # Override replaces the full set, including clearing it when no tags are supplied
    # The bound limits assignment statements while the selected rows are locked
    add_tag_ids: list[uuid.UUID] = Field(default=[], max_length=MAX_IMPORT_TAGS_PER_ROW)
    override_tags: bool = Field(default=False, strict=True)

    @field_validator("add_tag_ids")
    @classmethod
    def deduplicate_tag_ids(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        """Keep one assignment operation per tag without changing omitted fields"""
        return list(dict.fromkeys(value))

    # Where a row's own account sits and what it records as the other side, once resolved against
    # its own resulting direction. Which of the two an unset field leaves alone is not fixed by name
    transfer_from: TransferEnd | None = None
    transfer_to: TransferEnd | None = None

    # Which way every transaction should end up pointing, applied as the sign of its amount. Reverse
    # flips each row's own direction rather than naming an absolute one, and a row already pointing
    # the way debit or credit asks for is left as it is
    direction: BulkDirectionChange | None = None

    # Applied exactly as direction is, but only to the rows whose resulting category records a far
    # side. Refused beside direction, since both set the sign of the same amount
    transfer_direction: BulkDirectionChange | None = None

    @field_validator(*_BULK_UPDATE_NON_NULLABLE_FIELDS, mode="before")
    @classmethod
    def reject_explicit_null(cls, value: object, info: ValidationInfo) -> object:
        """Reject a field sent as null that has no null to write.

        Runs only on a field the request carried, since a field taking its default is not validated.

        Raises:
            ValueError: The field was sent as null
        """
        if value is None:
            raise ValueError(f"{info.field_name} cannot be null")
        return value

    @model_validator(mode="after")
    def check_request_changes_something(self) -> BulkUpdateTransactionsRequest:
        """Reject a request that would report a count for a write it never made.

        Raises:
            ValueError: The request carried no field to set, or only an empty tag list
        """
        sent = self.model_fields_set - {"transaction_ids"}

        # Empty additions and a disabled override are no-ops, but an enabled override clears tags
        if not self.add_tag_ids:
            sent -= {"add_tag_ids"}
        if not self.override_tags:
            sent -= {"override_tags"}
        if not sent:
            raise ValueError("A bulk edit must set at least one detail")
        return self

    @model_validator(mode="after")
    def check_ends_have_the_account_column_to_themselves(self) -> BulkUpdateTransactionsRequest:
        """Reject account_id sent together with either transfer end.

        An end writes account_id on every row whose resulting direction makes it that row's own end,
        and the request cannot tell which rows those are, so account_id beside an end is two answers
        for the same column.

        Raises:
            ValueError: account_id was sent with transfer_from or transfer_to
        """
        if "account_id" not in self.model_fields_set:
            return self
        if {"transfer_from", "transfer_to"} & self.model_fields_set:
            raise ValueError("account_id cannot be sent with transfer_from or transfer_to")
        return self

    @model_validator(mode="after")
    def check_direction_has_the_amount_sign_to_itself(self) -> BulkUpdateTransactionsRequest:
        """Reject direction sent together with transfer_direction.

        Both set the sign of the same amount, one for every row and the other for the rows whose
        resulting category records a far side, so sending both is two answers for that sign.

        Raises:
            ValueError: direction and transfer_direction were both sent
        """
        if {"direction", "transfer_direction"} <= self.model_fields_set:
            raise ValueError("direction cannot be sent with transfer_direction")
        return self


class BulkUpdateTransactionsResponse(BaseModel):
    """Summary of a bulk transaction edit."""

    transactions_updated: int
    affected_account_ids: list[uuid.UUID]


class BulkDeleteTransactionsRequest(RequestModel):
    """Delete several transactions at once, all of them or none."""

    transaction_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_BULK_UPDATE_TRANSACTIONS)


class BulkDeleteTransactionsResponse(BaseModel):
    """Summary of a bulk transaction delete."""

    transactions_deleted: int
    affected_account_ids: list[uuid.UUID]


class ExportSelectedTransactionsRequest(RequestModel):
    """Export exactly the chosen transactions as a CSV file."""

    transaction_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_BULK_UPDATE_TRANSACTIONS)
