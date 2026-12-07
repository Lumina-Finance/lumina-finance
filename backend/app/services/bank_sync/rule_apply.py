"""Putting every waiting new item through the person's import rules as they stand now, and saving the result

The press covers every waiting new item in the person's own personal accounts, whatever accounts the
list shows, since the rules are the person's. The ids are read with no lock. Then, a chunk at a time,
the rows are locked by id in id order and nothing else is, because an account's link is held by a
sync for its whole write and this press lifts no review pause. Rows alone in id order can't deadlock
with the writers that take links and then rows in id order. What was decided meanwhile is left out
once the lock is held. Each chunk is committed, so a long press never holds many rows at once

The rules come first, and a waiting bank item none of them matched is then filled from how the person
filed similar bank transactions before (auto_match.py), unless they apply their rules themselves

A sync and a press may interleave. Each write stores a fill with the digest of the rules that gave
it, so an older fill written late leaves the offer up and the next press settles it. An item whose
values change is saved by the ORM and so moves its version. One whose values come out the same only
takes the new digest, by an update that leaves the version alone, so a selection made before the
press is still taken by a bulk add or dismissal
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition, ReviewItemSource
from app.models.base import CategoryKind
from app.models.user import ImportRulesMode, User
from app.schemas.bank_review import ApplyImportRulesResponse
from app.services.accounts.access import own_personal_account_condition
from app.services.bank_sync import rule_fills
from app.services.bank_sync.auto_match import AutoMatchHistory, AutoMatchItem, auto_match_items, load_history
from app.services.bank_sync.review_state import AWAITING_REVIEW
from app.services.bank_sync.rule_fills import candidate_of, fill_items, fill_to_saved, load_rule_fill_context
from app.services.cache_state import mark_user_status_changed
from app.services.import_rules.file_rows import NO_KEYS, read_fill_targets
from app.services.import_rules.loading import tag_key
from app.services.import_rules.matching import MatchCandidate

logger = logging.getLogger(__name__)


async def _read_waiting_ids(db: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    """Read the ids of the waiting new items of the person's own personal accounts in id order, with no lock"""
    rows = await db.scalars(
        select(BankTransaction.id)
        .join(Account, Account.id == BankTransaction.account_id)
        .where(AWAITING_REVIEW, own_personal_account_condition(user_id))
        .order_by(BankTransaction.id)
    )
    return list(rows)


async def _read_candidates(
    db: AsyncSession, user_id: uuid.UUID, waiting: Sequence[tuple[BankTransaction, str]]
) -> tuple[list[MatchCandidate], list[frozenset[str]]]:
    """Return what the rules compare for each waiting item, and the tags each already carries

    An item from a file is read as the file filed it: a row with a transfer category is a transfer, which
    the rules leave alone, and its tags are the ones the file gave, so a tag a rule adds that the file
    gave counts once. A bank item is neither

    Args:
        db: Active database session
        user_id: The person reviewing
        waiting: Each locked waiting item with its account's currency
    """
    files = [record.file_values for record, _ in waiting if record.source == ReviewItemSource.FILE and record.file_values]
    targets = await read_fill_targets(
        db,
        user_id,
        set(),
        {uuid.UUID(file["category_id"]) for file in files if "category_id" in file},
        {uuid.UUID(tag_id) for file in files for tag_id in file.get("tag_ids", [])},
    )
    candidates: list[MatchCandidate] = []
    tag_keys: list[frozenset[str]] = []
    for record, currency in waiting:
        candidate = candidate_of(record, currency)
        keys = NO_KEYS
        if record.source == ReviewItemSource.FILE:
            file = record.file_values or {}
            category = targets.categories.get(uuid.UUID(file["category_id"])) if "category_id" in file else None
            candidate = replace(candidate, is_transfer=category is not None and category.kind == CategoryKind.TRANSFER)
            keys = frozenset(
                tag_key(targets.tags[uuid.UUID(tag_id)].name) for tag_id in file.get("tag_ids", []) if uuid.UUID(tag_id) in targets.tags
            )
        candidates.append(candidate)
        tag_keys.append(keys)
    return candidates, tag_keys


async def _apply_to_chunk(
    db: AsyncSession, user_id: uuid.UUID, ids: Sequence[uuid.UUID], context: rule_fills.RuleFillContext, history: AutoMatchHistory | None
) -> int:
    """Lock a chunk of items, save what the rules give each and commit, returning how many items' values changed

    A bank item no rule matched is given what the owner's past transactions say, when a history is passed. An item from a
    file is left to the rules alone
    """
    rows = await db.execute(
        select(BankTransaction, Account.currency)
        .join(Account, Account.id == BankTransaction.account_id)
        .where(BankTransaction.id.in_(ids), own_personal_account_condition(user_id))
        .order_by(BankTransaction.id)
        .with_for_update(of=BankTransaction)
        .execution_options(populate_existing=True)
    )

    # Decided elsewhere before the lock was granted, so left alone
    waiting = [(record, currency) for record, currency in rows if record.disposition == BankTransactionDisposition.AWAITING_REVIEW]
    if not waiting:
        await db.rollback()
        return 0
    saved: list[dict[str, Any] | None] = [None] * len(waiting)
    unmatched = list(range(len(waiting)))
    if context.has_rules:
        candidates, tag_keys = await _read_candidates(db, user_id, waiting)
        fills = await fill_items(context, candidates, tag_keys)
        saved = [fill_to_saved(fill) for fill in fills]
        unmatched = [place for place, fill in enumerate(fills) if not fill.matched]
    if history is not None:
        unmatched = [place for place in unmatched if waiting[place][0].source == ReviewItemSource.BANK]
        try:
            matches = await auto_match_items(
                history,
                [
                    AutoMatchItem(waiting[place][0].description, waiting[place][0].observed_amount, waiting[place][0].account_id)
                    for place in unmatched
                ],
            )
        except Exception:
            # Best effort: the rules' values are still saved when the matching fails
            logger.exception("Auto-match couldn't fill %d waiting bank items", len(unmatched))
            matches = [None] * len(unmatched)
        for place, values in zip(unmatched, matches, strict=True):
            saved[place] = values

    changed = 0
    digest_only: list[uuid.UUID] = []
    for (record, _), values in zip(waiting, saved, strict=True):
        if record.rule_fill != values:
            record.rule_fill = values
            record.rules_version = context.version
            changed += 1
        elif record.rules_version != context.version:
            digest_only.append(record.id)
    if digest_only:
        await db.execute(
            update(BankTransaction)
            .where(BankTransaction.id.in_(digest_only))
            .values(rules_version=context.version)
            .execution_options(synchronize_session=False)
        )
    # A new digest alone changes what the list says about the rules, so it refreshes the list too. The
    # press changes none of the ledger, so the data mark an import's undo compares with stays where it was
    if changed or digest_only:
        await mark_user_status_changed(db, user_id)
    await db.commit()
    return changed


async def apply_import_rules_to_review_items(db: AsyncSession, user: User) -> ApplyImportRulesResponse:
    """Put every waiting new item of the user's own accounts through their import rules and save the values

    Args:
        db: Active database session
        user: The user reviewing

    Returns:
        How many waiting items' saved values differ after the press

    Raises:
        HTTPException 409: A rule names a category that is gone, which is a rule changed at that moment
    """
    # Kept apart from the user, whose attributes a rollback or commit expires
    user_id = user.id
    mode = user.import_rules_mode
    ids = await _read_waiting_ids(db, user_id)
    if not ids:
        return ApplyImportRulesResponse(changed_count=0)

    # Read after the ids, so the digest saved is of rules at least as new as the items it covers. Someone who
    # applies their rules themselves gets nothing from their past transactions, and the press reads those once
    context = await load_rule_fill_context(db, user_id)
    history = None
    if mode != ImportRulesMode.MANUAL:
        try:
            history = await load_history(db, user_id)
        except Exception:
            # Best effort: past transactions that can't be read leave the items with what the rules give them,
            # and the rollback below clears the failed statement
            logger.exception("Auto-match couldn't read the past transactions, so the press fills from the rules alone")
    await db.rollback()
    changed = 0
    chunk_size = rule_fills.SCAN_CHUNK_SIZE
    for start in range(0, len(ids), chunk_size):
        changed += await _apply_to_chunk(db, user_id, ids[start : start + chunk_size], context, history)
    return ApplyImportRulesResponse(changed_count=changed)
