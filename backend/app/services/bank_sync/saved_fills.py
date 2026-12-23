"""Reading the rule values saved on waiting bank items

The values were worked out when the item arrived and saved with ids only, so every read here looks
the records up as they are now, in one batched statement for each kind. A merchant, category or tag
that is gone since is dropped and the item reads as needing that value, which is ordinary: a
merchant no rule names any longer can be deleted, and a merge deletes the record it moves from. So
nothing here uses the shared load that answers 409 for an id that is gone

`is_addable` is the one test of whether what an item holds is enough to add it. The state of the
button, the press of it and the list's answer all go through it, so the button never promises what
the press refuses. A category's kind is checked again on every read, since the kind isn't part of the
digest of the rules
"""

import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import aclosing
from dataclasses import dataclass
from datetime import date
from typing import Any

from sqlalchemy import ColumnElement, Select, Uuid, and_, cast, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.bank_transaction import BankTransaction, ReviewItemSource
from app.models.transaction import Transaction
from app.models.user import User
from app.schemas.bank_review import (
    AutoMatchProgress,
    BankReviewRulesResponse,
    ReviewGivenValue,
    ReviewItemRuleFill,
    ReviewRuleCategory,
    ReviewRuleCategoryLeftOut,
    ReviewRuleTagsLeftOut,
)
from app.schemas.import_rule import ImportRuleReference
from app.schemas.import_run import MAX_IMPORT_TAGS_PER_ROW
from app.schemas.limits import MAX_TRANSACTION_NOTES_LENGTH
from app.services.accounts.access import own_personal_account_condition
from app.services.allowance.currency import find_session_foreign_currencies_reason
from app.services.bank_sync import rule_fills
from app.services.bank_sync.availability import LIVE_LINK
from app.services.bank_sync.manual_entries import read_import_starts
from app.services.bank_sync.review_state import AWAITING_REVIEW
from app.services.bank_sync.rule_fills import ItemFill
from app.services.import_rules.category_fit import category_misfit, rule_category_misfit
from app.services.import_rules.file_rows import FillTargets, read_fill_targets
from app.services.import_rules.loading import load_import_rules
from app.services.import_rules.matching import RuleRef, Supplied
from app.services.transactions.bank_transaction_ids import find_held_bank_transactions
from app.utils.date_window import get_window_error


@dataclass(frozen=True)
class SavedItem:
    """A waiting new item as the list and the press read it

    Attributes:
        id: The bank transaction's id, also its review item's
        amount: Signed amount in the account's minor units, or None when the bank's can't be stored
        date: The bank's date
        archived: Whether the account is archived
        saved: What the rules gave it, as saved, or None when they gave it nothing
    """

    id: uuid.UUID
    amount: int | None
    date: date
    archived: bool
    saved: dict[str, Any] | None
    file_values: dict[str, Any] | None = None
    supplied: bool = False
    unusable: bool = False


def saved_item_of(record: BankTransaction, archived: bool, supplied: bool = False, unusable: bool = False) -> SavedItem:
    """Return a new item's bank transaction as the list and the press read it"""
    return SavedItem(
        record.id, record.observed_amount, record.observed_date, archived, record.rule_fill, record.file_values, supplied, unusable
    )


async def _read_unusable_file_rows(db: AsyncSession, records: Sequence[BankTransaction]) -> set[uuid.UUID]:
    """Return the ids of the file rows an add would refuse for what the file itself holds

    A row is unusable once the other account of its transfer is gone, or once its account's ledger holds
    the bank ID it carries, since another import or a move put that transaction there after the row waited

    Args:
        db: Active database session
        records: The waiting rows of imported files
    """
    held = await find_held_bank_transactions(
        db, {(record.account_id, record.bank_transaction_hash) for record in records if record.bank_transaction_hash is not None}
    )
    counterparties = {
        uuid.UUID(record.file_values["counterparty_account_id"])
        for record in records
        if record.file_values and "counterparty_account_id" in record.file_values
    }
    existing = set(await db.scalars(select(Account.id).where(Account.id.in_(counterparties)))) if counterparties else set()
    return {
        record.id
        for record in records
        if (record.account_id, record.bank_transaction_hash) in held
        or (
            record.file_values is not None
            and "counterparty_account_id" in record.file_values
            and uuid.UUID(record.file_values["counterparty_account_id"]) not in existing
        )
    }


async def read_saved_items(db: AsyncSession, rows: Sequence[tuple[BankTransaction, bool]]) -> list[SavedItem]:
    """Return new items read from their bank transactions and whether each one's account is archived, in the order given

    An item from a file on a day its account's bank supplies is marked, since adding it would be refused.
    So is one that holds a bank ID its account's ledger already has, or a transfer to an account that is gone,
    so one such row never stops the press that adds the others

    Args:
        db: Active database session
        rows: Each new item's bank transaction with whether its account is archived
    """
    file_rows = [record for record, _ in rows if record.source == ReviewItemSource.FILE]
    import_starts = await read_import_starts(db, {record.account_id for record in file_rows})
    unusable = await _read_unusable_file_rows(db, file_rows)
    return [
        saved_item_of(
            record,
            archived,
            record.source == ReviewItemSource.FILE
            and record.account_id in import_starts
            and record.observed_date >= import_starts[record.account_id],
            record.id in unusable,
        )
        for record, archived in rows
    ]


async def read_saved_targets(db: AsyncSession, user_id: uuid.UUID, items: Sequence[SavedItem]) -> FillTargets:
    """Read the merchants, categories and tags the items' saved values name as they are now, one statement for each kind

    A tag or category the item left out is never read, since nothing shows it by name

    Args:
        db: Active database session
        user_id: The person the items belong to
        items: The items whose saved values are about to be read

    Returns:
        The records found by id, leaving out each one that is gone
    """
    saved = [item.saved for item in items if item.saved]
    files = [item.file_values for item in items if item.file_values]
    return await read_fill_targets(
        db,
        user_id,
        merchant_ids={_id(entry["merchant"]) for entry in saved if "merchant" in entry}
        | {uuid.UUID(entry["merchant_id"]) for entry in files if "merchant_id" in entry},
        category_ids={_id(entry[key]) for entry in saved for key in ("category", "category_left_out") if key in entry}
        | {uuid.UUID(entry["category_id"]) for entry in files if "category_id" in entry},
        tag_ids={_id(tag) for entry in saved for tag in entry.get("tags", [])}
        | {uuid.UUID(tag_id) for entry in files for tag_id in entry.get("tag_ids", [])},
    )


def _id(value: Mapping[str, Any]) -> uuid.UUID:
    """Return the id of a saved value"""
    return uuid.UUID(value["id"])


def _supplied(value: Mapping[str, Any]) -> Supplied:
    """Return a saved value as what a rule supplied, or as matched from past transactions when no rule is behind it"""
    if value.get("auto_match"):
        return Supplied(_id(value), None, auto_matched=True)
    return Supplied(_id(value), RuleRef(uuid.UUID(value["rule"]["id"]), value["rule"]["name"]))


def _from_file(value: str) -> Supplied:
    """Return an id the imported file gave an item as a value no rule is behind"""
    return Supplied(uuid.UUID(value), None)


def read_saved_fill(item: SavedItem, targets: FillTargets) -> ItemFill:
    """Rebuild what the rules gave an item from its saved values and the records as they are now

    A value whose record is gone is left out. A category matched from past transactions is held to the
    item's direction again, while one a rule gave stays whichever way the money went

    An item from a file starts from what the file gave it, and the rules' values stand in for the
    file's merchant and category and add their tags to the file's. The file's own category is never
    held to the item's direction, since the file filed it there

    Args:
        item: The item with its saved values
        targets: The records the values name, as read now
    """
    saved = item.saved or {}
    file = item.file_values or {}
    file_merchant = _from_file(file["merchant_id"]) if "merchant_id" in file and uuid.UUID(file["merchant_id"]) in targets.merchants else None
    file_category = _from_file(file["category_id"]) if "category_id" in file and uuid.UUID(file["category_id"]) in targets.categories else None
    merchant = _supplied(saved["merchant"]) if "merchant" in saved and _id(saved["merchant"]) in targets.merchants else file_merchant
    category = _supplied(saved["category"]) if "category" in saved and _id(saved["category"]) in targets.categories else None
    category_left_out = None
    if category is not None:
        kind = targets.categories[category.value].kind
        # Whether a rule's category may be for the other direction was settled as it was saved. Turning
        # that off since leaves waiting items as they are until the rules are applied again
        if category.auto_matched:
            reason = category_misfit(kind, item.amount)
        else:
            reason = rule_category_misfit(kind, item.amount, either_direction=True)
        if reason is not None:
            # A category matched from past transactions that no longer fits is simply not filled
            category, category_left_out = file_category, None if category.auto_matched else (category, reason)
    else:
        category = file_category
        if "category_left_out" in saved and _id(saved["category_left_out"]) in targets.categories:
            category_left_out = (_supplied(saved["category_left_out"]), saved["category_left_out"]["reason"])
    file_tags = tuple(_from_file(tag_id) for tag_id in file.get("tag_ids", []) if uuid.UUID(tag_id) in targets.tags)
    file_tag_ids = {tag.value for tag in file_tags}
    tags = (*file_tags, *(_supplied(tag) for tag in saved.get("tags", []) if _id(tag) in targets.tags and _id(tag) not in file_tag_ids))
    tags_left_out = tuple(_supplied(tag) for tag in saved.get("tags_left_out", []))
    return ItemFill(
        merchant=merchant,
        category=category,
        category_left_out=category_left_out,
        tags=tags,
        tags_left_out=tags_left_out,
        matched=any((merchant, category, category_left_out, tags, tags_left_out)),
    )


def is_addable(item: SavedItem, fill: ItemFill) -> bool:
    """Return whether an item holds all it needs to be added to the ledger, and nothing a write refuses for a known reason

    It needs a merchant and a category, an amount that can be read, an account that isn't archived, a date a
    transaction accepts, no more tags than a transaction carries, and for an item from a file a day its account's
    bank doesn't supply, a bank ID its account's ledger doesn't already hold and a transfer to an account that
    still exists
    """
    return (
        fill.merchant is not None
        and fill.category is not None
        and item.amount is not None
        and not item.archived
        and not item.supplied
        and not item.unusable
        and get_window_error(item.date) is None
        and not fill.tags_left_out
    )


def file_row_notes(record: BankTransaction) -> str | None:
    """Return the notes a waiting file row is added with, cut to what a transaction's notes hold

    A row staged before notes were capped may wait with more, and adding it keeps the start of them
    rather than failing the add
    """
    return record.note[:MAX_TRANSACTION_NOTES_LENGTH] if record.note else record.note


def file_entry_values(record: BankTransaction, fill: ItemFill) -> dict[str, Any]:
    """Return what a row of an imported file adds to the entry its ledger transaction is written from, and nothing for a bank item

    The file's own note is the transaction's notes. The other account of a transfer comes along only
    when the category is the file's own, since no other category records one

    Args:
        record: The waiting item
        fill: What the item reads as filled with now
    """
    if record.source != ReviewItemSource.FILE:
        return {}
    values: dict[str, Any] = {"notes": file_row_notes(record)}
    file = record.file_values or {}
    if fill.category is not None and fill.category.rule is None and "counterparty_account_scope" in file:
        values["counterparty_account_scope"] = file["counterparty_account_scope"]
        if "counterparty_account_id" in file:
            values["counterparty_account_id"] = uuid.UUID(file["counterparty_account_id"])
    return values


async def keep_addable(db: AsyncSession, user_id: uuid.UUID, items: Sequence[SavedItem]) -> list[SavedItem]:
    """Return the items that can be added, rebuilt from their saved values and the records as they are now, in the order given"""
    targets = await read_saved_targets(db, user_id, items)
    return [item for item in items if is_addable(item, read_saved_fill(item, targets))]


def candidates_query(scope: Sequence[ColumnElement[bool]]) -> Select:
    """Return the one statement reading the waiting new items of a scope whose saved values or file hold a merchant and a category

    Args:
        scope: The conditions limiting the items to the accounts in scope, which join Account
    """
    supplied_day = (
        select(BankAccountLink.id)
        .where(
            BankAccountLink.account_id == BankTransaction.account_id,
            LIVE_LINK,
            BankAccountLink.import_start <= BankTransaction.observed_date,
        )
        .exists()
    )
    # The same two reasons read_saved_items marks a file row unusable: its account's ledger holds its bank ID,
    # or the other account of its transfer is gone
    other_account = aliased(Account)
    held_bank_id = (
        select(Transaction.id)
        .where(
            Transaction.account_id == BankTransaction.account_id,
            Transaction.bank_transaction_hash == BankTransaction.bank_transaction_hash,
        )
        .exists()
    )
    transfer_account_gone = and_(
        BankTransaction.file_values.has_key("counterparty_account_id"),
        ~select(other_account.id).where(other_account.id == cast(BankTransaction.file_values["counterparty_account_id"].astext, Uuid)).exists(),
    )
    return (
        select(
            BankTransaction.id,
            BankTransaction.observed_amount,
            BankTransaction.observed_date,
            Account.is_archived,
            BankTransaction.rule_fill,
            BankTransaction.file_values,
            and_(BankTransaction.source == ReviewItemSource.FILE, supplied_day),
            and_(BankTransaction.source == ReviewItemSource.FILE, or_(held_bank_id, transfer_account_gone)),
        )
        .join(Account, Account.id == BankTransaction.account_id)
        .where(
            AWAITING_REVIEW,
            or_(BankTransaction.rule_fill.has_key("merchant"), BankTransaction.file_values.has_key("merchant_id")),
            or_(BankTransaction.rule_fill.has_key("category"), BankTransaction.file_values.has_key("category_id")),
            *scope,
        )
    )


async def writable_accounts_scope(db: AsyncSession, user: User) -> list[ColumnElement[bool]]:
    """Return the condition keeping out the accounts the installed check holds read-only, or none when it holds none

    Nothing can be added to a read-only account, so approving all leaves its items waiting and the button
    doesn't count them. The check is asked only when the user holds an account in another currency, as
    every other read of read-only records does

    Args:
        db: Active database session
        user: The user reviewing
    """
    holds_other_currency = await db.scalar(
        select(exists().where(own_personal_account_condition(user.id), Account.currency != user.base_currency))
    )
    if not holds_other_currency or await find_session_foreign_currencies_reason(db, user.id) is None:
        return []

    # The review list and the press reach only the user's own personal accounts. The check reaches those by currency alone
    return [Account.currency == user.base_currency]


async def stream_candidates(db: AsyncSession, scope: Sequence[ColumnElement[bool]], *, newest_first: bool) -> AsyncIterator[list[SavedItem]]:
    """Yield the candidates of a scope a chunk at a time from one statement, so thousands never sit in memory at once

    A caller that stops early closes this, which closes the statement's cursor
    """
    query = candidates_query(scope)
    if newest_first:
        query = query.order_by(BankTransaction.observed_date.desc(), BankTransaction.id.desc())
    result = await db.stream(query.execution_options(yield_per=rule_fills.SCAN_CHUNK_SIZE))
    try:
        async for rows in result.partitions():
            yield [SavedItem(*row) for row in rows]
    finally:
        await result.close()


async def any_addable(db: AsyncSession, user_id: uuid.UUID, scope: Sequence[ColumnElement[bool]]) -> bool:
    """Say whether any waiting new item of the scope can be added, reading chunks of candidates until one counts"""
    async with aclosing(stream_candidates(db, scope, newest_first=False)) as chunks:
        async for items in chunks:
            if await keep_addable(db, user_id, items):
                return True
    return False


async def rules_changed(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Say whether the rules, or whether they set categories in either direction, changed since a waiting new item was put through them

    Looks over every one the person has. True when a waiting new item in the person's own personal accounts, whatever the list is
    filtered to, holds another digest than the rules have now. A person with no rules is offered
    nothing unless an item still holds values from a rule since deleted
    """
    waiting = select(BankTransaction.id).join(Account, Account.id == BankTransaction.account_id)
    waiting = waiting.where(AWAITING_REVIEW, own_personal_account_condition(user_id))
    if not await db.scalar(select(exists(waiting))):
        return False
    loaded = await load_import_rules(db, user_id)
    stale = BankTransaction.rules_version.is_distinct_from(loaded.version)
    if not loaded.rules:
        stale &= BankTransaction.rule_fill.is_not(None)
    return bool(await db.scalar(select(exists(waiting.where(stale)))))


def _reference(supplied: Supplied) -> ImportRuleReference | None:
    """Return the rule behind a value, or None for a value the file gave"""
    return None if supplied.rule is None else ImportRuleReference(id=supplied.rule.id, name=supplied.rule.name)


def _given(supplied: Supplied, name: str) -> ReviewGivenValue:
    """Return a value an item is filled with, with its name and the rule behind it if there is one"""
    return ReviewGivenValue(id=supplied.value, name=name, rule=_reference(supplied), auto_matched=supplied.auto_matched)


def build_rule_fill(fill: ItemFill, targets: FillTargets) -> ReviewItemRuleFill | None:
    """Return what the rules fill in for an item as the list carries it, or None when nothing is left of what they gave it"""
    if not fill.matched:
        return None
    merchant = None if fill.merchant is None else _given(fill.merchant, targets.merchants[fill.merchant.value].name)
    category = None
    if fill.category is not None:
        record = targets.categories[fill.category.value]
        category = ReviewRuleCategory(
            id=fill.category.value,
            name=record.name,
            rule=_reference(fill.category),
            auto_matched=fill.category.auto_matched,
            kind=record.kind,
        )
    category_left_out = None
    if fill.category_left_out is not None:
        supplied, reason = fill.category_left_out
        record = targets.categories[supplied.value]
        category_left_out = ReviewRuleCategoryLeftOut(
            id=supplied.value, name=record.name, rule=_reference(supplied), kind=record.kind, reason=reason
        )
    tags_left_out = None
    if fill.tags_left_out:
        rules = {tag.rule.id: _reference(tag) for tag in fill.tags_left_out}
        tags_left_out = ReviewRuleTagsLeftOut(
            rules=list(rules.values()), count=len(fill.tags_left_out), limit=MAX_IMPORT_TAGS_PER_ROW, reason="too_many"
        )
    return ReviewItemRuleFill(
        merchant=merchant,
        category=category,
        tags=[_given(tag, targets.tags[tag.value].name) for tag in fill.tags],
        category_left_out=category_left_out,
        tags_left_out=tags_left_out,
    )


@dataclass(frozen=True)
class PageRules:
    """What the rules give a page of the list

    Attributes:
        fills: What the saved values read as now for each new item of the page that holds any, by item id
        rules: The two facts over every waiting item for the first page, else None
    """

    fills: dict[uuid.UUID, ReviewItemRuleFill]
    rules: BankReviewRulesResponse | None


async def read_page_rules(
    db: AsyncSession,
    user_id: uuid.UUID,
    scope: Sequence[ColumnElement[bool]],
    items: Sequence[SavedItem],
    *,
    first_page: bool,
    any_waiting: bool,
    writable: Sequence[ColumnElement[bool]] = (),
    auto_match_progress: AutoMatchProgress | None = None,
) -> PageRules:
    """Read what the saved values of a page's new items say now, with the facts over the whole scope for the first page

    Args:
        db: Active database session
        user_id: The user reviewing
        scope: The conditions limiting the list to the accounts shown
        items: The new items of the page
        first_page: Whether the page is the first, which answers the facts
        any_waiting: Whether any new item waits in the scope, since `any_addable` is false for none and costs nothing then.
            `changed` covers the person's own accounts whatever the scope, so it is always read
        writable: The condition keeping out read-only accounts, from `writable_accounts_scope`, for the first page
        auto_match_progress: How far the person is from auto-match starting, from `read_progress`, for the first page
    """
    fills: dict[uuid.UUID, ReviewItemRuleFill] = {}
    if any(item.saved or item.file_values for item in items):
        targets = await read_saved_targets(db, user_id, items)
        for item in items:
            rule_fill = build_rule_fill(read_saved_fill(item, targets), targets)
            if rule_fill is not None:
                fills[item.id] = rule_fill
    rules = None
    if first_page:
        addable = any_waiting and await any_addable(db, user_id, [*scope, *writable])

        # An item ready to add in a read-only account would otherwise leave Approve all saying no item holds
        # a merchant and a category, so the check's own sentence says why instead
        read_only_reason = None
        if any_waiting and not addable and writable and await any_addable(db, user_id, scope):
            read_only_reason = await find_session_foreign_currencies_reason(db, user_id)
        rules = BankReviewRulesResponse(
            any_addable=addable,
            changed=await rules_changed(db, user_id),
            read_only_reason=read_only_reason,
            auto_match_progress=auto_match_progress,
        )
    return PageRules(fills, rules)
