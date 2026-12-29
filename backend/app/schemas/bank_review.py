"""Bank review schemas"""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.bank_transaction import CorrectableBankField, EditableBankField
from app.models.base import CategoryKind, TransferCounterpartyScope
from app.schemas.bank_sync import BankValues
from app.schemas.import_rule import ImportRuleReference
from app.schemas.import_run import MAX_IMPORT_TAGS_PER_ROW
from app.schemas.limits import MAX_TRANSACTION_NOTES_LENGTH, Counter
from app.schemas.request_model import RequestModel
from app.schemas.transaction import MAX_BULK_UPDATE_TRANSACTIONS, MAX_SPLIT_PARTS, TransactionEntry, TransactionPartEntry
from app.utils.date_window import WindowDate

# The most accounts one request to approve all names
MAX_APPROVE_ACCOUNTS = 500

# A bank transaction to add or dismiss, or a change or removal the bank reports for one already in the ledger
ReviewItemKind = Literal["new", "correction", "removal"]

# Why a rule's category is left out of an item: a transfer category never fills, and while the owner's
# rules don't set categories in either direction an income or expense one only fills the direction its
# kind names. An amount of zero, or one the bank sent unreadable, has no direction
CategoryLeftOutReason = Literal["income_for_money_out", "expense_for_money_in", "transfer", "no_direction"]


class ReviewGivenValue(BaseModel):
    """A merchant, category or tag an item is filled with, and the rule that gave it

    A value the imported file gave an item has no rule behind it. Neither has one matched from the
    owner's past transactions, and that one is marked as matched
    """

    id: uuid.UUID
    name: str
    rule: ImportRuleReference | None
    auto_matched: bool = False


class ReviewRuleCategory(ReviewGivenValue):
    """A category the rules give an item, with its kind"""

    kind: CategoryKind


class ReviewRuleCategoryLeftOut(ReviewRuleCategory):
    """A category a rule gives that doesn't fit the item, so the item isn't filled with it"""

    reason: CategoryLeftOutReason


class ReviewRuleTagsLeftOut(BaseModel):
    """The tags the rules give an item that together pass what one transaction carries, so none is filled in"""

    # The rules that add them, first checked first
    rules: list[ImportRuleReference]

    # How many tags the rules add, and the most a transaction carries
    count: int
    limit: int
    reason: Literal["too_many"]


class ReviewItemRuleFill(BaseModel):
    """What the user's import rules filled in for one new item when it arrived, read with the records as they are now"""

    merchant: ReviewGivenValue | None

    # A rule's may be for the other direction, such as an expense category on a refund. One matched from
    # past transactions always fits the item's direction
    category: ReviewRuleCategory | None
    tags: list[ReviewGivenValue]

    # Set when the rules' category, or their tags, were left out, and why
    category_left_out: ReviewRuleCategoryLeftOut | None
    tags_left_out: ReviewRuleTagsLeftOut | None


class BankReviewItemResponse(BaseModel):
    """One item waiting for review, outside the ledger and every calculation until the user decides"""

    id: uuid.UUID
    kind: ReviewItemKind
    account_id: uuid.UUID
    provider: str | None
    provider_name: str

    # Where the item came from: a bank sync, or a file imported by someone who applies their rules themselves
    source: Literal["bank", "file"] = "bank"
    received_at: datetime

    # Moves on whenever the item changes, so a bulk add or dismiss takes only what the list showed
    version: int

    # The bank's values: the whole item for a new one, the proposal for a correction, the last it
    # sent for a removal
    bank: BankValues

    # The ledger transaction a correction or removal is about, and its approved values, null on a new item
    transaction_id: uuid.UUID | None
    current: BankValues | None
    changed_fields: list[CorrectableBankField]

    # The fields the correction changes that the user had edited
    protected_fields: list[EditableBankField]

    # Whether the ledger transaction is split into parts. Its parts must then take a new amount with it
    is_split: bool = False

    # The other end of a transfer an imported file gave the item, kept even when its category waits to be
    # chosen. Null on a bank item and on a file item that names none
    counterparty_account_id: uuid.UUID | None = None
    counterparty_account_scope: TransferCounterpartyScope | None = None

    # What the import rules fill in. Null on a correction or removal and on a new item no rule matches
    rule_fill: ReviewItemRuleFill | None = None


class BankReviewCountsResponse(BaseModel):
    """How many items wait of each kind, across every page"""

    new: int
    correction: int
    removal: int


class AutoMatchProgress(BaseModel):
    """How far a person is from filing enough imported transactions for items to be matched from them"""

    filed: int
    needed: int


class BankReviewRulesResponse(BaseModel):
    """What the saved rule values of the waiting new items say, across every page"""

    # Whether approving all would add any waiting item of the accounts listed
    any_addable: bool

    # Whether the rules, or whether they set categories in either direction, changed since a waiting item of
    # any of the user's own accounts was put through them, whatever accounts are listed. Applying the rules
    # puts every one through them again
    changed: bool

    # The installed check's sentence when an item could be added but every such item sits in an account
    # the check keeps read-only, so Approve all says why it adds nothing. None otherwise
    read_only_reason: str | None = None

    # Set while the person has auto-match on and has filed fewer imported transactions than it needs
    auto_match_progress: AutoMatchProgress | None = None


class BankReviewPageResponse(BaseModel):
    """One page of the items waiting for review, newest first by the bank's date"""

    items: list[BankReviewItemResponse]
    counts: BankReviewCountsResponse

    # Read for the first page only, null on the pages after it
    rules: BankReviewRulesResponse | None = None

    # Sent back as the cursor to read the page after this one, null on the last page
    next_cursor: str | None


class BankReviewBacklogResponse(BaseModel):
    """An account's new items waiting for review, and whether its sync is paused or warned for them"""

    account_id: uuid.UUID

    # New items awaiting their first review, the count the warning and the pause read
    waiting_new_count: int

    # The account's sync is held until enough items are reviewed, never while an import runs or while
    # only the user can restart the sync
    paused: bool

    # Enough items wait that the sync will soon pause, on a linked account neither paused, importing
    # nor waiting for only the user to restart its sync
    review_warning: bool


class BulkReviewItemRequest(RequestModel):
    """One new item the user selected, at the version the review list showed"""

    id: uuid.UUID
    version: Counter


class BulkDismissReviewItemsRequest(RequestModel):
    """The new items to dismiss, each only while it is still at the version sent

    As many as a bulk edit of the ledger takes, since one selection spans both
    """

    items: list[BulkReviewItemRequest] = Field(min_length=1, max_length=MAX_BULK_UPDATE_TRANSACTIONS)


class BulkAddReviewItemsRequest(BulkDismissReviewItemsRequest):
    """The new items to add to the ledger with one set of values, each with its own bank amount

    Merchant and category are required, as for one item. Each item keeps its bank date unless a date
    is sent for all of them
    """

    merchant_id: uuid.UUID
    category_id: uuid.UUID
    tag_ids: list[uuid.UUID] = Field(default=[], max_length=MAX_IMPORT_TAGS_PER_ROW)
    notes: str | None = Field(None, max_length=MAX_TRANSACTION_NOTES_LENGTH)
    dt: WindowDate | None = None


class BulkApproveReviewItemsRequest(BulkDismissReviewItemsRequest):
    """The new items to add to the ledger, each with the merchant, category and tags saved on it"""


class BulkApproveReviewItemsResponse(BaseModel):
    """What approving the ticked items added"""

    # In the order sent
    added_ids: list[uuid.UUID]

    # The items sent that weren't added and still wait: not ready, changed since they were ticked, or in a
    # read-only account. One decided elsewhere no longer waits, so it isn't counted
    still_waiting_count: int


class BulkReviewResultResponse(BaseModel):
    """Which items sent a bulk decision took, and which it skipped, each in the order sent"""

    decided_ids: list[uuid.UUID]

    # Items that changed since the list showed them, were decided elsewhere, are gone or aren't the
    # user's. Each stays as it was
    skipped_ids: list[uuid.UUID]


class RebalancedParts(RequestModel):
    """The parts a split transaction takes with a bank amount, so they add up to it

    Left out, the parts stay as they are, which a decision changing a split transaction's amount refuses
    """

    parts: list[TransactionPartEntry] | None = Field(default=None, max_length=MAX_SPLIT_PARTS)


class AcceptBankChangeRequest(RebalancedParts):
    """How a split transaction's parts add up to the bank's corrected amount, when the correction changes it"""


class RestoreBankValueRequest(RebalancedParts):
    """The edited field of a bank-imported transaction to put the bank's latest value back on"""

    field: EditableBankField


class AddReviewItemRequest(TransactionEntry):
    """The values a new bank item goes into the ledger with, the bank's or the user's own

    The item's account and its currency are where it goes. The amount, in signed minor units of
    that currency, is always sent, so an item whose bank amount the currency can't hold gets one
    """

    # Adds the item split into these parts. Empty adds it unsplit
    parts: list[TransactionPartEntry] = Field(default=[], max_length=MAX_SPLIT_PARTS)


class ApproveAllReviewItemsRequest(RequestModel):
    """Add every waiting new item whose saved rule values give a merchant and a category, over the accounts the list shows"""

    # The accounts the list is filtered to, or every one of the user's own when left out
    account_ids: list[uuid.UUID] | None = Field(None, max_length=MAX_APPROVE_ACCOUNTS)


class ApplyImportRulesResponse(BaseModel):
    """What applying the import rules to the waiting items changed"""

    # The waiting items whose saved values differ after the press. It is none when the rules gave every item what it held
    changed_count: int


class ApproveAllReviewItemsResponse(BaseModel):
    """What approving all the waiting items added"""

    added_ids: list[uuid.UUID]

    # The accounts the added items went to, whose ledgers changed
    account_ids: list[uuid.UUID]

    # More items than one press adds are left to add
    more_to_add: bool
