"""Split a transaction into parts that count in its place

A split transaction is a folder. Its parts carry the categories, merchants, tags and amounts every
total reads, and it keeps its own row only so its account, date, amount and bank tie stay as the bank
or the user recorded them
"""

import uuid
from collections.abc import Collection, Sequence

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.category import Category, CategoryKind
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.models.transaction_link import TransactionLink
from app.models.user import User
from app.schemas.transaction import MIN_SPLIT_PARTS, TransactionPartEntry
from app.services.transactions.links import refuse_broken_links
from app.services.transactions.tags import get_attached_tag_ids, replace_transaction_tag_assignments
from app.services.transactions.validation import (
    get_valid_transaction_tag_ids,
    validate_transaction_category_access,
    validate_transaction_merchant_access,
)

TOO_FEW_PARTS_DETAIL = "Add at least 2 parts"
PARTS_DONT_ADD_UP_DETAIL = "The parts must add up to the transaction's amount"
PART_DIRECTION_DETAIL = "Each part must be more than zero and go the same way as the transaction"
TRANSFER_SPLIT_DETAIL = "Transfers can't be split"
TRANSFER_PART_DETAIL = "A part can't be a transfer or a balance adjustment"
PART_SPLIT_DETAIL = "A part can't be split"
SHARED_ACCOUNT_SPLIT_DETAIL = "Only transactions in your own accounts can be split"
LINKED_EXPENSE_SPLIT_DETAIL = "Please unlink this expense's refunds before splitting it"
LINKED_REFUND_SPLIT_DETAIL = "Please unlink this refund before splitting it"
LINKED_PART_REMOVAL_DETAIL = "Please unlink this part's refunds before removing it"
UNKNOWN_PART_DETAIL = "This part isn't one of the transaction's parts"
SPLIT_FOLDER_DETAIL = "A split transaction's category, merchant and tags come from its parts. Please change them in its parts"
SPLIT_AMOUNT_DETAIL = "The parts must add up to the new amount. Please change the parts with it"
PART_FIELDS_DETAIL = "A part's amount, date and account come from its split transaction. Please change them there"
PART_DELETE_DETAIL = "A part can't be deleted on its own. Please remove it in its split transaction's window"

BULK_SPLIT_SHARED_DETAIL = (
    "Split transactions and their parts can't take a new account, date or direction in bulk. "
    "Please change them in the split transaction's window"
)
BULK_SPLIT_FOLDER_DETAIL = (
    "A split transaction's category, merchant and tags come from its parts. Please leave split transactions out of this edit"
)

# The fields a part's own window may change. Everything else follows its split transaction
PART_EDITABLE_FIELDS = frozenset({"category_id", "merchant_id", "tag_ids", "notes"})

# The bulk edit fields a split transaction and its parts share, so neither takes them alone
_BULK_FIELDS_SPLITS_SHARE = frozenset({"account_id", "dt", "direction", "transfer_direction", "transfer_from", "transfer_to"})


def refuse_split_in_shared_account(account: Account, user: User) -> None:
    """Refuse splitting a transaction in an account someone else shares with the user

    Raises:
        HTTPException 422: The account isn't the user's own
    """
    if account.owner_id != user.id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=SHARED_ACCOUNT_SPLIT_DETAIL)


async def load_parts(db: AsyncSession, split_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, list[Transaction]]:
    """Return the parts of each split transaction, in their order

    Args:
        db: Active database session
        split_ids: Split transactions whose parts to load

    Returns:
        Each split transaction's parts keyed by its id, empty for one with none
    """
    parts_by_split: dict[uuid.UUID, list[Transaction]] = {split_id: [] for split_id in split_ids}
    if not split_ids:
        return parts_by_split
    rows = await db.execute(
        select(Transaction).where(Transaction.split_parent_id.in_(split_ids)).order_by(Transaction.split_position),
    )
    for part in rows.scalars():
        parts_by_split[part.split_parent_id].append(part)
    return parts_by_split


async def write_split(
    db: AsyncSession,
    user: User,
    txn: Transaction,
    account: Account,
    entries: Sequence[TransactionPartEntry],
) -> None:
    """Replace a transaction's parts with these, or remove its split when there are none, without committing

    The transaction's own amount, date and account are already written. Each part takes its account,
    date, currency and FX rate, and the transaction takes the first part's category, merchant and tags,
    so removing the split later leaves those. An entry naming an existing part keeps that part, its
    refund links included. A part left out is deleted, unless a refund is linked to it

    Args:
        db: Active database session
        user: The user saving the split
        txn: The transaction, locked and checked writable by the caller
        account: The transaction's account
        entries: The parts, in the order the user entered them, or none to remove the split

    Raises:
        HTTPException 422: The split breaks one of the rules this module's details name
    """
    if txn.split_parent_id is not None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=PART_SPLIT_DETAIL)
    existing = (await load_parts(db, [txn.id]))[txn.id]
    if not entries:
        await _delete_parts(db, existing)
        txn.is_split = False
        await db.flush()
        return

    refuse_split_in_shared_account(account, user)
    if len(entries) < MIN_SPLIT_PARTS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=TOO_FEW_PARTS_DETAIL)

    # A part keeps what the transaction or one of its parts already uses, even something the user can't newly pick
    stored = [txn, *existing]
    stored_category_ids = {transaction.category_id for transaction in stored}
    stored_merchant_ids = {transaction.merchant_id for transaction in stored if transaction.merchant_id is not None}
    stored_tag_ids = await get_attached_tag_ids(db, [transaction.id for transaction in stored])
    category = await validate_transaction_category_access(db, txn.category_id, user.id, stored_ids=stored_category_ids)
    if category.kind == CategoryKind.TRANSFER:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=TRANSFER_SPLIT_DETAIL)
    if not txn.is_split:
        await _refuse_linked_transaction(db, txn.id)
    if any(entry.amount == 0 or (entry.amount > 0) != (txn.amount > 0) for entry in entries):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=PART_DIRECTION_DETAIL)
    if sum(entry.amount for entry in entries) != txn.amount:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=PARTS_DONT_ADD_UP_DETAIL)

    tag_ids_by_entry = []
    for entry in entries:
        part_category = await validate_transaction_category_access(db, entry.category_id, user.id, stored_ids=stored_category_ids)
        if part_category.kind == CategoryKind.TRANSFER:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=TRANSFER_PART_DETAIL)
        await validate_transaction_merchant_access(db, entry.merchant_id, user.id, stored_ids=stored_merchant_ids)
        tag_ids = await get_valid_transaction_tag_ids(db, user.id, entry.tag_ids, stored_ids=stored_tag_ids) if entry.tag_ids else []
        tag_ids_by_entry.append(tag_ids)

    existing_by_id = {part.id: part for part in existing}
    kept_ids = {entry.id for entry in entries if entry.id is not None}
    if not kept_ids <= existing_by_id.keys():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=UNKNOWN_PART_DETAIL)
    await _delete_parts(db, [part for part in existing if part.id not in kept_ids])

    parts = []
    for position, entry in enumerate(entries):
        part = existing_by_id.get(entry.id) if entry.id is not None else None
        if part is None:
            part = Transaction(created_by_user_id=user.id, split_parent_id=txn.id)
            db.add(part)
        part.split_position = position
        part.category_id = entry.category_id
        part.merchant_id = entry.merchant_id
        part.amount = entry.amount
        part.notes = entry.notes
        parts.append(part)
    follow_split(txn, parts)
    txn.is_split = True
    first = entries[0]
    txn.category_id = first.category_id
    txn.merchant_id = first.merchant_id
    txn.counterparty_account_id = None
    txn.counterparty_account_scope = None
    await db.flush()

    for part, tag_ids in zip(parts, tag_ids_by_entry, strict=True):
        await replace_transaction_tag_assignments(db, part.id, tag_ids)
    await replace_transaction_tag_assignments(db, txn.id, tag_ids_by_entry[0])
    await db.flush()

    # A kept part's new category or amount may no longer suit the refund linked to it
    await refuse_broken_links(db, kept_ids)


def follow_split(txn: Transaction, parts: Sequence[Transaction]) -> None:
    """Give parts their split transaction's account, date, currency and FX rate

    Args:
        txn: The split transaction
        parts: Its parts
    """
    for part in parts:
        part.account_id = txn.account_id
        part.dt = txn.dt
        part.currency = txn.currency
        part.fx_rate = txn.fx_rate


async def refuse_split_folder_edit(db: AsyncSession, txn: Transaction, changed_fields: dict) -> None:
    """Refuse an edit of a split transaction that changes what its parts decide, before anything is written

    A value sent unchanged passes, so a window sending the whole transaction back isn't refused

    Raises:
        HTTPException 422: The edit changes the category, merchant, tags or transfer ends
    """
    current = {
        "category_id": txn.category_id,
        "merchant_id": txn.merchant_id,
        "counterparty_account_id": txn.counterparty_account_id,
        "counterparty_account_scope": txn.counterparty_account_scope,
    }
    if any(field in changed_fields and changed_fields[field] != value for field, value in current.items()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=SPLIT_FOLDER_DETAIL)
    if "tag_ids" in changed_fields:
        tag_ids = set((await db.execute(select(TransactionTag.tag_id).where(TransactionTag.transaction_id == txn.id))).scalars())
        if set(changed_fields["tag_ids"] or []) != tag_ids:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=SPLIT_FOLDER_DETAIL)


async def follow_split_edit(db: AsyncSession, txn: Transaction) -> None:
    """Carry an edit of a split transaction's own row to its parts, without committing

    Args:
        db: Active database session
        txn: The split transaction, already edited

    Raises:
        HTTPException 422: The edit changed the amount without parts that add up to it
    """
    parts = (await load_parts(db, [txn.id]))[txn.id]
    if sum(part.amount for part in parts) != txn.amount:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=SPLIT_AMOUNT_DETAIL)
    follow_split(txn, parts)
    await db.flush()


def refuse_part_edit(changed_fields: Collection[str]) -> None:
    """Refuse an edit of a part's own row that changes what its split transaction decides

    Raises:
        HTTPException 422: The edit sends a field other than the category, merchant, tags or note
    """
    if set(changed_fields) - PART_EDITABLE_FIELDS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=PART_FIELDS_DETAIL)


async def mirror_first_part(db: AsyncSession, part: Transaction, tag_ids: list[uuid.UUID] | None) -> None:
    """Give a split transaction its first part's edited category, merchant and tags, without committing

    Args:
        db: Active database session
        part: The part, already edited
        tag_ids: The part's new tags, or None when the edit left them
    """
    if part.split_position != 0:
        return
    split = await db.get_one(Transaction, part.split_parent_id)
    split.category_id = part.category_id
    split.merchant_id = part.merchant_id
    if tag_ids is not None:
        await replace_transaction_tag_assignments(db, split.id, tag_ids)


def refuse_bulk_split_edit(
    transactions: Sequence[Transaction], sent: Collection[str], *, sets_tags: bool, part_category: Category | None
) -> None:
    """Refuse a bulk edit that would part a split transaction from its parts or change what its parts decide

    A part takes a new category, merchant, tags or note in bulk like any transaction, and a split
    transaction a new note

    Args:
        transactions: The rows the edit reaches
        sent: The fields the edit sent
        sets_tags: Whether the edit adds or replaces tags
        part_category: The category the edit sets, if any

    Raises:
        HTTPException 422: The edit moves, redates or turns a split transaction or a part, changes what a
            split transaction's parts decide, or makes a part a transfer
    """
    has_split = any(txn.is_split for txn in transactions)
    has_part = any(txn.split_parent_id is not None for txn in transactions)
    if (has_split or has_part) and set(sent) & _BULK_FIELDS_SPLITS_SHARE:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=BULK_SPLIT_SHARED_DETAIL)
    if has_split and (set(sent) & {"category_id", "merchant_id"} or sets_tags):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=BULK_SPLIT_FOLDER_DETAIL)
    if has_part and part_category is not None and part_category.kind == CategoryKind.TRANSFER:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=TRANSFER_PART_DETAIL)


async def mirror_first_parts(db: AsyncSession, transactions: Sequence[Transaction]) -> None:
    """Give each split transaction its first part's category, merchant and tags after a bulk edit, without committing

    Args:
        db: Active database session
        transactions: The rows a bulk edit wrote, refreshed
    """
    for part in transactions:
        if part.split_position == 0:
            tag_ids = list((await db.execute(select(TransactionTag.tag_id).where(TransactionTag.transaction_id == part.id))).scalars())
            await mirror_first_part(db, part, tag_ids)


def refuse_deleting_parts(transactions: Sequence[Transaction]) -> None:
    """Refuse deleting a part on its own, which would leave its split transaction's parts short of its amount

    Raises:
        HTTPException 422: One of the transactions is a part
    """
    if any(txn.split_parent_id is not None for txn in transactions):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=PART_DELETE_DETAIL)


def part_tags_condition(split_condition: ColumnElement[bool]) -> ColumnElement[bool]:
    """Select the tag assignments of the parts of the transactions a condition selects

    A deleted split transaction takes its parts with it through the database, and their tag
    assignments have to go first

    Args:
        split_condition: Selects the transactions being deleted

    Returns:
        A condition on TransactionTag
    """
    split_ids = select(Transaction.id).where(split_condition)
    return TransactionTag.transaction_id.in_(select(Transaction.id).where(Transaction.split_parent_id.in_(split_ids)))


async def _delete_parts(db: AsyncSession, parts: Sequence[Transaction]) -> None:
    """Delete parts with their tag assignments, refusing one a refund is linked to"""
    if not parts:
        return
    part_ids = [part.id for part in parts]
    linked = await db.scalar(
        select(TransactionLink.id)
        .where(or_(TransactionLink.refund_transaction_id.in_(part_ids), TransactionLink.original_transaction_id.in_(part_ids)))
        .limit(1),
    )
    if linked is not None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=LINKED_PART_REMOVAL_DETAIL)
    await db.execute(delete(TransactionTag).where(TransactionTag.transaction_id.in_(part_ids)))
    await db.execute(delete(Transaction).where(Transaction.id.in_(part_ids)))
    await db.flush()
    for part in parts:
        db.expunge(part)


async def _refuse_linked_transaction(db: AsyncSession, transaction_id: uuid.UUID) -> None:
    """Refuse splitting a transaction a refund link joins, since a link joins whole transactions or parts"""
    refund_id = await db.scalar(
        select(TransactionLink.refund_transaction_id)
        .where(or_(TransactionLink.refund_transaction_id == transaction_id, TransactionLink.original_transaction_id == transaction_id))
        .limit(1),
    )
    if refund_id is None:
        return
    detail = LINKED_REFUND_SPLIT_DETAIL if refund_id == transaction_id else LINKED_EXPENSE_SPLIT_DETAIL
    raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)
