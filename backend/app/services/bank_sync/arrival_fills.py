"""Putting the bank items a sync writes through the owner's import rules, so the values are saved as the items arrive

The fill must never fail a sync, which holds its links and rows locked in one transaction. So
everything it reads sits in a savepoint, a failure of any kind rolls that savepoint back alone, and
the items the sync writes are then saved unfilled, with no digest, for the owner to be offered the
rules for them. The rules, the accounts' currencies and the categories' kinds are read once for the
whole call however many items it writes

An item no rule matched is then filled from how the owner filed similar bank transactions before
(auto_match.py), unless they apply their rules themselves. That history is read once for the call too
"""

import asyncio
import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.user import ImportRulesMode, User
from app.services.bank_sync.auto_match import AutoMatchItem, auto_match_items, load_history
from app.services.bank_sync.rule_fills import fill_candidates, fill_to_saved, load_rule_fill_context
from app.services.import_rules.matching import MatchCandidate

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ArrivingItem:
    """The facts of one item a sync writes as waiting that the rules read

    Attributes:
        account_id: The account it waits on
        description: The bank's text
        note: The bank's own note about the payment
        amount: Signed amount in the account's minor units, or None when the bank's can't be stored
    """

    account_id: uuid.UUID
    description: str | None
    note: str | None
    amount: int | None


@dataclass(frozen=True)
class SavedFill:
    """What an item is saved with: the values the rules or its owner's past transactions gave it and the digest of the rules

    Both are None when the item was put through no rules, and the values alone are None when
    nothing gave it any
    """

    rule_fill: dict[str, Any] | None
    rules_version: str | None


# Saved on an item the rules couldn't be read for. The owner is then offered the rules for it
UNFILLED = SavedFill(None, None)


async def _auto_match(db: AsyncSession, user_id: uuid.UUID, items: Sequence[ArrivingItem]) -> list[dict[str, Any] | None]:
    """Fill the items from the owner's past transactions in a savepoint of its own, leaving them unfilled when that fails

    A failure here must leave the values the rules gave the other items saved, so it never reaches the caller
    """
    try:
        async with db.begin_nested():
            history = await load_history(db, user_id)
        return await auto_match_items(history, [AutoMatchItem(item.description, item.amount, item.account_id) for item in items])
    except Exception:
        # Best effort: past transactions that can't be read or matched must neither fail the sync nor take back the rules' values
        logger.exception("Auto-match couldn't fill %d new bank items, so they keep what the rules gave them", len(items))
        return [None] * len(items)


async def fill_arriving_items(db: AsyncSession, user_id: uuid.UUID, items: Sequence[ArrivingItem]) -> list[SavedFill]:
    """Put the items through the owner's rules and return what each is saved with, never raising

    A person with no rules still gets the digest of that empty set, so a rule they create later is
    told apart from items never put through any, and their past transactions can still fill an item.
    A person who applies their rules themselves gets none for any item, which reads as never put
    through the rules

    Args:
        db: The sync's session, with its transaction open and the items not yet flushed
        user_id: The owner of the rules
        items: The items the call writes as waiting

    Returns:
        One saved fill per item, in the same order
    """
    try:
        async with db.begin_nested():
            # Someone who applies their rules themselves has them left to a press, so an arriving item
            # waits with only what the bank sent and is offered the rules like one the rules couldn't be read for
            mode = await db.scalar(select(User.import_rules_mode).where(User.id == user_id))
            if mode == ImportRulesMode.MANUAL:
                return [UNFILLED] * len(items)
            context = await load_rule_fill_context(db, user_id)
            saved: list[dict[str, Any] | None] = [None] * len(items)
            unmatched = list(range(len(items)))
            if context.has_rules:
                currencies = dict(
                    (await db.execute(select(Account.id, Account.currency).where(Account.id.in_({item.account_id for item in items})))).all()
                )
                candidates = [
                    MatchCandidate(item.description, item.note, item.amount, currencies[item.account_id], item.account_id, is_transfer=False)
                    for item in items
                ]
                fills = await asyncio.to_thread(fill_candidates, context.matcher, candidates, context.category_kinds)
                saved = [fill_to_saved(fill) for fill in fills]
                unmatched = [place for place, fill in enumerate(fills) if not fill.matched]

            # An item no rule matched is filled from how the owner filed similar ones, the history read once for the call
            if unmatched:
                matches = await _auto_match(db, user_id, [items[place] for place in unmatched])
                for place, values in zip(unmatched, matches, strict=True):
                    saved[place] = values
            return [SavedFill(values, context.version) for values in saved]
    except Exception:
        # Best effort: a rule that can't be read or matched must never fail the sync that holds the locks
        logger.exception("Import rules couldn't be applied to %d new bank items, which are saved unfilled", len(items))
        return [UNFILLED] * len(items)
