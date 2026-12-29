"""Filling a waiting bank item from how its owner filed similar bank transactions before

An item no import rule matched gets a merchant, a category and tags when the owner's own accepted bank
transactions agree on them. The history is the newest accepted bank transactions of the owner's own
personal accounts: the bank's text, amount and account from the bank transaction, and the merchant,
category and tags the ledger transaction holds now, so a correction made in the ledger is what is
learned. A transfer category is never learned, since neither rules nor this set one

The history is read once for a call, and the matcher is pure, so it runs off the event loop. Merchant,
category and tags are judged apart: each is filled only when the closest history rows agree on it.
Nothing is filled until the owner has filed enough transactions for the agreement to mean something.
Every value is saved as an id marked `auto_match`, with no rule behind it, and the item still waits for review
"""

import asyncio
import math
import re
import uuid
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.dialects.postgresql import array_agg
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.account import Account
from app.models.bank_transaction import BankTransaction
from app.models.base import CategoryKind
from app.models.category import Category
from app.models.merchant import Merchant
from app.models.tag import TransactionTag
from app.models.transaction import COUNTED_TRANSACTION, Transaction
from app.models.user import ImportRulesMode, User
from app.schemas.bank_review import AutoMatchProgress
from app.services.accounts.access import own_personal_account_condition
from app.services.import_rules.category_fit import category_misfit

# The fewest filed transactions with a merchant before anything is filled. The replay test will set it
AUTO_MATCH_MIN_HISTORY = 50

# How many of the newest accepted bank transactions are learned from, so a long history costs a bounded read
AUTO_MATCH_HISTORY_LIMIT = 5000

# The least text similarity, from 0 to 1, for a history row to count as alike. The replay test will set it
SIMILARITY_THRESHOLD = 0.6

# How many of the closest rows are asked, for the merchant and for the category. The replay test will set it
CLOSEST_ROWS = 5

# How many of the closest rows must agree for a value to be filled. The replay test will set it
MIN_AGREEING_ROWS = 2

# What a row on the item's own account adds to its rank for the category. The replay test will set it
SAME_ACCOUNT_BONUS = 0.2

# The most that an amount as close as the item's adds to a row's rank for the category. The replay test will set it
AMOUNT_CLOSENESS_WEIGHT = 0.2


@dataclass(frozen=True)
class HistoryRow:
    """One accepted bank transaction as it is learned from

    Attributes:
        text: The bank's description, cleaned for comparing
        amount: Signed amount in the account's minor units, or None when neither the bank's nor the ledger's is known
        account_id: The account it is in
        merchant_id: The merchant the ledger transaction holds now, or None
        category_id: The category the ledger transaction holds now
        category_kind: The kind of that category
        tag_ids: The tags the ledger transaction holds now
    """

    text: str
    amount: int | None
    account_id: uuid.UUID
    merchant_id: uuid.UUID | None
    category_id: uuid.UUID
    category_kind: str
    tag_ids: frozenset[uuid.UUID]


@dataclass(frozen=True)
class AutoMatchHistory:
    """The owner's accepted bank transactions, newest first, and what the matcher reads beside them

    Built once with `build_history`, so its trigram index serves every item asked about it

    Attributes:
        rows: The history rows, newest first, so a tie goes to the newer one
        merchant_defaults: The default category of each merchant in the history that has one, with its kind
        row_trigrams: The trigrams of each row's text, in the rows' order
        by_trigram: The places of the rows holding each trigram
    """

    rows: Sequence[HistoryRow]
    merchant_defaults: Mapping[uuid.UUID, tuple[uuid.UUID, str]]
    row_trigrams: Sequence[frozenset[str]]
    by_trigram: Mapping[str, Sequence[int]]

    @property
    def is_open(self) -> bool:
        """Whether the owner has filed enough transactions with a merchant for anything to be filled"""
        return sum(row.merchant_id is not None for row in self.rows) >= AUTO_MATCH_MIN_HISTORY


@dataclass(frozen=True)
class AutoMatchItem:
    """What the matcher reads of one waiting item

    Attributes:
        description: The bank's text, or None
        amount: Signed amount in the account's minor units, or None when the bank's can't be stored
        account_id: The account it waits on
    """

    description: str | None
    amount: int | None
    account_id: uuid.UUID


@dataclass(frozen=True)
class AutoFill:
    """What the history gives one item, each value None or empty when the closest rows don't agree on it"""

    merchant_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    tag_ids: tuple[uuid.UUID, ...] = ()


def clean_text(text: str | None) -> str:
    """Return text as it is compared: lowercase, letters and digits only, runs of digits removed, spaces collapsed

    A run of digits is a store number or a reference, and it differs between payments to the same place
    """
    spaced = re.sub(r"[\W_]+", " ", (text or "").lower())
    return " ".join(re.sub(r"\d+", " ", spaced).split())


def _trigrams(cleaned: str) -> frozenset[str]:
    """Return the character trigrams of cleaned text, padded with two spaces before and one after as the text search of the database does"""
    if not cleaned:
        return frozenset()
    padded = f"  {cleaned} "
    return frozenset(padded[start : start + 3] for start in range(len(padded) - 2))


def build_history(rows: Sequence[HistoryRow], merchant_defaults: Mapping[uuid.UUID, tuple[uuid.UUID, str]]) -> AutoMatchHistory:
    """Return the history of these rows, newest first, with the trigram index every item asked about it shares

    Pure, so it can run off the event loop
    """
    row_trigrams = [_trigrams(row.text) for row in rows]
    by_trigram: dict[str, list[int]] = {}
    for place, trigrams in enumerate(row_trigrams):
        for trigram in trigrams:
            by_trigram.setdefault(trigram, []).append(place)
    return AutoMatchHistory(rows, merchant_defaults, row_trigrams, by_trigram)


def _from_history(statement: Select, user_id: uuid.UUID) -> Select:
    """Return the statement over the history rows: accepted bank transactions of the owner's own personal accounts with no transfer category

    Grouped resources are left out here, in the one place the history is read. So are split transactions.
    A split transaction holds only its first part's category, and its parts have no bank transaction of their own
    """
    return (
        statement.select_from(BankTransaction)
        .join(Transaction, Transaction.id == BankTransaction.transaction_id)
        .join(Category, Category.id == Transaction.category_id)
        .join(Account, Account.id == BankTransaction.account_id)
        .where(
            BankTransaction.owner_id == user_id,
            own_personal_account_condition(user_id),
            Category.kind != CategoryKind.TRANSFER,
            COUNTED_TRANSACTION,
        )
    )


async def load_history(db: AsyncSession, user_id: uuid.UUID) -> AutoMatchHistory:
    """Read the owner's newest accepted bank transactions with what the ledger holds for each now, in two statements

    Read as the owner, as the rules are, so row-level security applies beside the owner condition

    Args:
        db: Active database session
        user_id: The owner

    Returns:
        The history, newest first. Its default categories are read only once the history is open
    """
    # The amount is the bank's, or the ledger's where the bank's couldn't be stored exactly
    tag_ids = select(array_agg(TransactionTag.tag_id)).where(TransactionTag.transaction_id == Transaction.id).scalar_subquery()
    statement = (
        _from_history(
            select(
                BankTransaction.description,
                func.coalesce(BankTransaction.observed_amount, Transaction.amount),
                BankTransaction.account_id,
                Transaction.merchant_id,
                Transaction.category_id,
                Category.kind,
                tag_ids,
            ),
            user_id,
        )
        .order_by(Transaction.dt.desc(), Transaction.id.desc())
        .limit(AUTO_MATCH_HISTORY_LIMIT)
    )
    records = (await db.execute(statement)).all()
    defaults: dict[uuid.UUID, tuple[uuid.UUID, str]] = {}
    merchants = {record[3] for record in records if record[3] is not None}
    if sum(record[3] is not None for record in records) >= AUTO_MATCH_MIN_HISTORY:
        default = aliased(Category)
        found = await db.execute(
            select(Merchant.id, default.id, default.kind)
            .join(default, default.id == Merchant.default_category_id)
            .where(Merchant.id.in_(merchants), Merchant.owner_id == user_id)
        )
        defaults = {merchant_id: (category_id, kind) for merchant_id, category_id, kind in found.all()}
    return await asyncio.to_thread(_history_of, records, defaults)


def _history_of(records: Sequence[Any], merchant_defaults: Mapping[uuid.UUID, tuple[uuid.UUID, str]]) -> AutoMatchHistory:
    """Return the history of the rows the statement read, cleaning each one's text and indexing it, off the event loop"""
    rows = [
        HistoryRow(clean_text(description), amount, account_id, merchant_id, category_id, kind, frozenset(tags or ()))
        for description, amount, account_id, merchant_id, category_id, kind, tags in records
    ]
    return build_history(rows, merchant_defaults)


async def read_progress(db: AsyncSession, user: User) -> AutoMatchProgress | None:
    """Return how many transactions with a merchant the owner has filed towards auto-match, or None when it is off or already running

    Counts only up to what is needed, so a long history costs a short read

    Args:
        db: Active database session
        user: The user reviewing
    """
    if user.import_rules_mode == ImportRulesMode.MANUAL:
        return None
    counted = _from_history(select(Transaction.id), user.id).where(Transaction.merchant_id.is_not(None)).limit(AUTO_MATCH_MIN_HISTORY)
    filed = await db.scalar(select(func.count()).select_from(counted.subquery()))
    if filed >= AUTO_MATCH_MIN_HISTORY:
        return None
    return AutoMatchProgress(filed=filed, needed=AUTO_MATCH_MIN_HISTORY)


def _agreed(values: Sequence[Any]) -> Any | None:
    """Return the one value every one of enough closest rows holds, or None when too few rows are asked or they differ"""
    if len(values) < MIN_AGREEING_ROWS or len(set(values)) != 1:
        return None
    return values[0]


def _closeness(amount: int, other: int) -> float:
    """Return how close two amounts of the same direction are, from 1 for equal to 0 once one is e times the other or more"""
    return max(0.0, 1 - abs(math.log(abs(amount) / abs(other))))


def match_items(history: AutoMatchHistory, items: Sequence[AutoMatchItem]) -> list[AutoFill]:
    """Ask the history about each item

    Pure, so it can run off the event loop. Each item is compared only with the history rows sharing a
    trigram of its text

    Args:
        history: The owner's history
        items: The waiting items, none of which an import rule matched

    Returns:
        One answer per item, in the same order, with nothing filled for any until the history is open
    """
    if not history.is_open:
        return [AutoFill()] * len(items)
    return [_match_item(history, item) for item in items]


def _match_item(history: AutoMatchHistory, item: AutoMatchItem) -> AutoFill:
    """Return what the history gives one item"""
    trigrams = _trigrams(clean_text(item.description))
    shared: Counter[int] = Counter()
    for trigram in trigrams:
        shared.update(history.by_trigram.get(trigram, ()))
    # Jaccard similarity of the two trigram sets, over only the rows sharing a trigram with the item
    similar: dict[int, float] = {}
    for place, count in shared.items():
        similarity = count / (len(trigrams) + len(history.row_trigrams[place]) - count)
        if similarity >= SIMILARITY_THRESHOLD:
            similar[place] = similarity
    rows = history.rows

    # The closest rows decide, whatever their merchant, so a row with none among them blocks the fill.
    # Ties go to the newer row, since the history is newest first
    closest = sorted(similar, key=lambda place: (-similar[place], place))[:CLOSEST_ROWS]
    merchant_id = _agreed([rows[place].merchant_id for place in closest])

    category_places: list[int] = []
    if item.amount:
        scores = {
            place: similar[place]
            + (SAME_ACCOUNT_BONUS if rows[place].account_id == item.account_id else 0)
            + AMOUNT_CLOSENESS_WEIGHT * _closeness(item.amount, rows[place].amount)
            for place in similar
            if rows[place].amount and (rows[place].amount > 0) == (item.amount > 0)
        }
        category_places = sorted(scores, key=lambda place: (-scores[place], place))[:CLOSEST_ROWS]
    category_id = _agreed([rows[place].category_id for place in category_places])

    # A category of the wrong kind for the item's direction is not filled, and the merchant's default then stands in as for none
    if category_id is not None and category_misfit(rows[category_places[0]].category_kind, item.amount) is not None:
        category_id = None
    if category_id is None and merchant_id is not None and merchant_id in history.merchant_defaults:
        default_id, default_kind = history.merchant_defaults[merchant_id]
        if category_misfit(default_kind, item.amount) is None:
            category_id = default_id

    # A tag all of the closest rows hold is one each carries, so the tags never pass what a transaction takes
    tag_ids: tuple[uuid.UUID, ...] = ()
    if len(category_places) >= MIN_AGREEING_ROWS:
        tag_ids = tuple(sorted(frozenset.intersection(*(rows[place].tag_ids for place in category_places)), key=str))
    return AutoFill(merchant_id, category_id, tag_ids)


def _saved_value(record_id: uuid.UUID) -> dict[str, Any]:
    """Return a value the history gives as it is saved: its id and the mark that no rule is behind it"""
    return {"id": str(record_id), "auto_match": True}


def auto_fill_to_saved(fill: AutoFill) -> dict[str, Any] | None:
    """Return what the history gave an item as it is saved on the item, or None when it gave nothing"""
    saved: dict[str, Any] = {}
    if fill.merchant_id is not None:
        saved["merchant"] = _saved_value(fill.merchant_id)
    if fill.category_id is not None:
        saved["category"] = _saved_value(fill.category_id)
    if fill.tag_ids:
        saved["tags"] = [_saved_value(tag_id) for tag_id in fill.tag_ids]
    return saved or None


async def auto_match_items(history: AutoMatchHistory, items: Sequence[AutoMatchItem]) -> list[dict[str, Any] | None]:
    """Ask the history about each item off the event loop, and return what each is saved with, or None for an item given nothing"""
    fills = await asyncio.to_thread(match_items, history, items)
    return [auto_fill_to_saved(fill) for fill in fills]
