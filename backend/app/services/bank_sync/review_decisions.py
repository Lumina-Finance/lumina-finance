"""Deciding bank items and the bank values of transactions already in the ledger

The actions are adding a new item or dismissing it, accepting or declining a correction, removing
or keeping a removed transaction, and restoring a bank value the user edited.

Adding writes the ledger transaction and accepts the bank transaction in one save, so neither
exists without the other, accepting a correction or restoring a bank value writes the bank's values
to the same ledger transaction and aligns it with them in one save, and removing deletes the ledger
transaction, its bank transaction with it, and rebuilds its balances in one save. Each action locks
the bank transaction before deciding, then any ledger transaction it writes, so a double submission
or any other write to the item, a sync's included, queues behind it and then finds the item as that
write left it. A repeated action answers as the first did without writing again, except a repeated
removal. That one finds nothing left and answers that the item wasn't found. Adding or dismissing can
leave 50 or fewer new items waiting. That lifts the account's review pause and queues its sync, so
every action first locks the connection that sync would need, then the account's links, the order
every writer takes connections, links, bank transactions and their ledger transactions in
"""

import uuid
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.bank_transaction import (
    OBSERVATION_COLUMNS,
    BankTransaction,
    BankTransactionDisposition,
    EditableBankField,
    OpenReviewKind,
    ReviewItemSource,
)
from app.models.base import PermissionLevel
from app.models.import_run import ImportRun
from app.models.transaction import Transaction
from app.models.user import User
from app.permissions import check_transaction_access
from app.schemas.bank_review import AddReviewItemRequest
from app.schemas.transaction import (
    CreateTransactionRequest,
    TransactionEntry,
    TransactionPartEntry,
    TransactionResponse,
    UpdateTransactionRequest,
)
from app.services.accounts.access import get_own_personal_account, own_personal_account_condition
from app.services.bank_sync.manual_entries import refuse_days_a_bank_supplies
from app.services.bank_sync.review_pause import lift_review_pauses, lock_account_links
from app.services.bank_sync.review_state import EDITABLE_COLUMNS, align_with_bank, approved_description, bank_values, edited_fields
from app.services.cache_state import mark_user_cache_changed, mark_user_status_changed
from app.services.transactions.creation import insert_transaction
from app.services.transactions.deletion import delete_transaction
from app.services.transactions.response_helpers import get_transaction_response
from app.services.transactions.update import apply_transaction_update

REVIEW_ITEM_NOT_FOUND = "Review item not found"

# Why restoring refuses a transaction that isn't the user's, was entered by hand, or is no longer
# tied to the bank
BANK_SOURCE_NOT_FOUND = "Bank source not found"

# Why restoring refuses a bank amount the account's currency can't hold without rounding
_UNSTORABLE_RESTORE_DETAIL = "The bank's amount has more decimal places than {currency} allows, so the app can't restore the amount"

# Why an added item refuses a transfer counterparty the user can see but doesn't own alone
_COUNTERPARTY_NOT_OWN_DETAIL = "Transfers from a bank item can't go to an account shared with a group"

# Why adding a row of an imported file refuses a bank transaction its account already holds
_ALREADY_IN_LEDGER_DETAIL = "This transaction is already in your ledger"

# Why the decisions on a correction or removal refuse an item that never reached the ledger
_NOT_IN_LEDGER_DETAIL = "This item isn't in your ledger, so no bank change is awaiting a decision"

# Why removing refuses a transaction the bank hasn't asked to remove, or whose removal the user kept
_NO_REMOVAL_DETAIL = "This transaction has no bank removal waiting, so the transaction stays in your ledger"

# Why a correction's decisions refuse a correction a removal has since taken the place of
_REMOVAL_WAITING_DETAIL = "This transaction has a bank removal waiting. Please decide the removal first"

# Why accepting refuses a bank amount the account's currency can't hold without rounding
_UNSTORABLE_AMOUNT_DETAIL = (
    "The bank's amount has more decimal places than {currency} allows. Please keep your current value and edit the amount instead"
)


async def add_review_item_to_ledger(db: AsyncSession, user: User, item_id: uuid.UUID, request: AddReviewItemRequest) -> TransactionResponse:
    """Add a new bank item to the ledger with the user's values and accept it, in one save

    The ledger transaction passes the checks a hand-entered one does, except the days a linked
    account's bank supplies, since this one is the bank's. A row of an imported file is not the bank's,
    so it is checked for those days like a hand-entered one. A transfer's counterparty has to be one
    of the user's own personal accounts, as for the item itself. The ledger transaction is aligned
    with the bank's date and amount, so a date or amount the user changed counts as edited, and so
    does any amount entered for one the bank sent that couldn't be stored. An item already added
    answers with its transaction, so a double submission adds it once. A row of an imported file is
    deleted when it is added, so a repeat of its add finds nothing

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The item to add: its bank transaction's id
        request: The date, amount, merchant, category and other values to add it with

    Returns:
        The ledger transaction, with its bank source

    Raises:
        HTTPException 403: The transfer counterparty is visible but isn't the user's own personal
            account, or the installed allowance check refused one more stored transaction
        HTTPException 404: The item isn't one of the user's, or was withdrawn by the bank, or is a
            row of an imported file already added, or the transfer counterparty isn't visible to the user
        HTTPException 409: The item was dismissed, or is a row of an imported file whose bank ID
            the account's ledger already holds
        HTTPException 422: A value fails the checks a new transaction passes, or a row of an
            imported file is dated on a day a linked account's bank supplies
    """
    record, account, links = await _lock_review_item(db, user, item_id)
    if record.disposition == BankTransactionDisposition.ACCEPTED:
        return await _ledger_response(db, record)
    if record.disposition == BankTransactionDisposition.DISMISSED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This item was dismissed, so the item can't be added to your ledger")
    if request.counterparty_account_id is not None:
        await get_own_personal_account(db, request.counterparty_account_id, user.id, not_own_detail=_COUNTERPARTY_NOT_OWN_DETAIL)

    txn = await write_new_item(db, user, record, account, request)
    await lift_review_pauses(db, user.id, links)
    await mark_user_cache_changed(db, user.id)
    return await _commit_with_response(db, txn)


async def dismiss_review_item(db: AsyncSession, user: User, item_id: uuid.UUID) -> None:
    """Dismiss a new bank item, keeping only its identity so the bank sending it again doesn't bring it back

    An item already dismissed is left as it is, so a double submission dismisses it once

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The item to dismiss: its bank transaction's id

    Raises:
        HTTPException 404: The item isn't one of the user's, or was withdrawn by the bank
        HTTPException 409: The item is already in the ledger
    """
    record, _, links = await _lock_review_item(db, user, item_id)
    if record.disposition == BankTransactionDisposition.DISMISSED:
        return
    if record.disposition == BankTransactionDisposition.ACCEPTED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This item is already in your ledger, so you can't dismiss the item")

    is_file_row = record.source == ReviewItemSource.FILE
    await write_dismissal(db, record)
    await lift_review_pauses(db, user.id, links)
    await mark_dismissals(db, user.id, any_file_row=is_file_row)
    await db.commit()


async def accept_bank_change(
    db: AsyncSession, user: User, item_id: uuid.UUID, *, parts: list[TransactionPartEntry] | None = None
) -> TransactionResponse:
    """Write the bank's values for the fields a correction changes to its ledger transaction and close it, in one save

    The ledger transaction keeps its id and bank source and passes the checks an edit does, and its
    balances are rebuilt from the earlier of its old and new dates. Fields the correction doesn't
    change keep the ledger's values. Each field written is aligned with the bank, so a value the user
    had edited is replaced and no longer counts as edited. The bank's description has no ledger
    field, so accepting it only closes the correction and ends any description the user kept, so
    the ledger follows the bank's. Values the user declined before no longer stand, so the bank
    sending them again asks again. A correction already decided answers with the transaction as it
    stands, so a double submission accepts it once. A split transaction takes a changed amount only
    with parts that add up to it, saved in the same write

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The correction: its bank transaction's id
        parts: A split transaction's parts adding up to the bank's amount, or None to leave them as they are

    Returns:
        The ledger transaction, with its bank source

    Raises:
        HTTPException 404: The item isn't one of the user's
        HTTPException 409: The item isn't in the ledger, a removal has taken the correction's place,
            or another change held the transaction too long
        HTTPException 422: The bank's amount can't be stored exactly, a value fails the checks an
            edit passes, or a split transaction's parts don't add up to the bank's amount
    """
    record, account, _ = await _lock_review_item(db, user, item_id)
    _refuse_unless_in_ledger(record)
    if record.open_kind == OpenReviewKind.REMOVAL:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_REMOVAL_WAITING_DETAIL)
    if record.open_kind != OpenReviewKind.CORRECTION:
        return await _ledger_response(db, record)
    if "amount" in record.previous_values and record.observed_amount is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_UNSTORABLE_AMOUNT_DETAIL.format(currency=account.currency)
        )

    changed = [field for field in EDITABLE_COLUMNS if field in record.previous_values]
    txn = await check_transaction_access(db, record.transaction_id, user.id, PermissionLevel.WRITE, lock_for_update=True)
    bank = {EDITABLE_COLUMNS[field].ledger: getattr(record, EDITABLE_COLUMNS[field].observed) for field in changed}
    await apply_transaction_update(db, user, txn, _bank_update(bank, parts))
    align_with_bank(record, record.previous_values)
    record.open_kind = None
    record.previous_values = None
    await db.flush()
    await mark_user_cache_changed(db, user.id)
    return await _commit_with_response(db, txn)


async def keep_current_value(db: AsyncSession, user: User, item_id: uuid.UUID) -> TransactionResponse:
    """Close a correction leaving the ledger transaction as it is, so the bank's values it proposed don't come back

    The bank's values stay stored as its latest, and the changed date and amount are aligned with
    them, so the ledger's own count as edited. The ledger has no description, so the one it was
    decided with is kept in its place while the bank's differs. The values declined are remembered,
    so the bank sending them again opens nothing until accepting a change, or the bank matching the
    ledger or the description kept, aligns a field and replaces them. A correction already decided
    answers with the transaction as it stands, so a double submission keeps it once

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The correction: its bank transaction's id

    Returns:
        The ledger transaction, with its bank source

    Raises:
        HTTPException 404: The item isn't one of the user's
        HTTPException 409: The item isn't in the ledger, or a removal has taken the correction's place
    """
    record, _, _ = await _lock_review_item(db, user, item_id)
    _refuse_unless_in_ledger(record)
    if record.open_kind == OpenReviewKind.REMOVAL:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_REMOVAL_WAITING_DETAIL)
    if record.open_kind != OpenReviewKind.CORRECTION:
        return await _ledger_response(db, record)

    kept = approved_description(record)
    align_with_bank(record, record.previous_values)

    # The ledger keeps the description it was decided with, as it keeps its date and amount
    record.kept_description = kept if kept != record.description else None
    record.declined_observation = bank_values(record)
    record.open_kind = None
    record.previous_values = None

    # Keeping the current value changes none of the ledger, so the data mark an import's undo
    # compares with stays where it was
    await mark_user_status_changed(db, user.id)
    return await _commit_with_response(db, await db.get_one(Transaction, record.transaction_id))


async def remove_from_ledger(db: AsyncSession, user: User, item_id: uuid.UUID) -> None:
    """Delete the ledger transaction the bank removed, with its bank transaction, and rebuild its balances, in one save

    It works while the account is linked, since the bank asked for it. The bank transaction is
    locked before the ledger transaction, the order the sync and the other decisions take them in.
    Nothing of the bank transaction is kept, so a repeated removal finds no item, and the bank
    sending the same transaction again later brings it in as a new item

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The removal: its bank transaction's id

    Raises:
        HTTPException 404: The item isn't one of the user's, or is already removed
        HTTPException 409: The item isn't in the ledger, has no removal waiting, or another change
            held the transaction too long
        HTTPException 422: The account is archived
    """
    record, _, _ = await _lock_review_item(db, user, item_id)
    _refuse_unless_in_ledger(record)
    if record.open_kind != OpenReviewKind.REMOVAL:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_NO_REMOVAL_DETAIL)

    txn = await check_transaction_access(db, record.transaction_id, user.id, PermissionLevel.WRITE, lock_for_update=True)
    await delete_transaction(db, txn)
    await mark_user_cache_changed(db, user.id)
    await db.commit()


async def keep_transaction(db: AsyncSession, user: User, item_id: uuid.UUID) -> TransactionResponse:
    """Close a removal leaving the ledger transaction as it is

    The removal stays recorded, so the bank sending it again opens nothing. A correction the
    removal took the place of is still undecided, so it opens again. A removal already decided
    answers with the transaction as it stands, so a double submission keeps it once

    Args:
        db: Active database session
        user: The user reviewing
        item_id: The removal: its bank transaction's id

    Returns:
        The ledger transaction, with its bank source

    Raises:
        HTTPException 404: The item isn't one of the user's
        HTTPException 409: The item isn't in the ledger
    """
    record, _, _ = await _lock_review_item(db, user, item_id)
    _refuse_unless_in_ledger(record)
    if record.open_kind != OpenReviewKind.REMOVAL:
        return await _ledger_response(db, record)

    record.open_kind = OpenReviewKind.CORRECTION if record.previous_values else None

    # Keeping the transaction changes none of the ledger, so the data mark an import's undo compares
    # with stays where it was
    await mark_user_status_changed(db, user.id)
    return await _commit_with_response(db, await db.get_one(Transaction, record.transaction_id))


async def restore_bank_value(
    db: AsyncSession,
    user: User,
    transaction_id: uuid.UUID,
    field: EditableBankField,
    *,
    parts: list[TransactionPartEntry] | None = None,
) -> TransactionResponse:
    """Write the bank's latest date or amount to a bank-imported transaction where the user edited it, in one save

    The transaction keeps its id and bank source and passes the checks an edit does, and its
    balances are rebuilt from the earlier of its old and new dates. An amount brings the bank's sign
    with it, so the direction follows the bank. The field is aligned with the bank, so it no longer
    counts as edited, and the values the user declined
    before no longer stand. A correction waiting on the field is settled, since the ledger now holds
    the bank's value, and closes once it has no field left. A field that isn't edited answers with
    the transaction as it stands, so a double submission restores it once, and a correction waiting
    on a field the user left alone stays theirs to decide. A split transaction takes the bank's amount
    only with parts that add up to it, saved in the same write

    Args:
        db: Active database session
        user: The user restoring the value
        transaction_id: The bank-imported ledger transaction
        field: The edited field to put the bank's value back on
        parts: A split transaction's parts adding up to the bank's amount, or None to leave them as they are

    Returns:
        The ledger transaction, with its bank source

    Raises:
        HTTPException 404: The user has no bank-imported transaction with this id. That covers one
            that is someone else's or was entered by hand, since only a personal account is linked
        HTTPException 409: Another change held the transaction too long
        HTTPException 422: The bank's amount can't be stored exactly, the bank's value fails the
            checks an edit passes, or a split transaction's parts don't add up to the bank's amount
    """
    record, account, _ = await _lock_bank_transaction(db, user, BankTransaction.transaction_id == transaction_id, BANK_SOURCE_NOT_FOUND)

    txn = await check_transaction_access(db, transaction_id, user.id, PermissionLevel.WRITE, lock_for_update=True)
    if field not in edited_fields(record, txn.dt, txn.amount):
        return await get_transaction_response(db, txn)
    columns = EDITABLE_COLUMNS[field]
    bank = getattr(record, columns.observed)
    if bank is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_UNSTORABLE_RESTORE_DETAIL.format(currency=account.currency)
        )

    await apply_transaction_update(db, user, txn, _bank_update({columns.ledger: bank}, parts))
    align_with_bank(record, [field])
    if record.previous_values is not None:
        record.previous_values = {name: value for name, value in record.previous_values.items() if name != field} or None

    # A removal stays open, keeping what is left of a correction it took the place of
    if record.open_kind == OpenReviewKind.CORRECTION and record.previous_values is None:
        record.open_kind = None
    await mark_user_cache_changed(db, user.id)
    return await _commit_with_response(db, txn)


async def write_new_item(
    db: AsyncSession,
    user: User,
    record: BankTransaction,
    account: Account,
    entry: TransactionEntry,
    *,
    rebuild_balances: bool = True,
    asked: bool = False,
) -> Transaction:
    """Write a locked new item's ledger transaction and accept the item, aligned with the bank's date and amount, without committing

    A caller adding many items passes rebuild_balances as False and rebuilds each account's balances
    itself once, from its earliest date. It also asks the allowance check once for them all and
    passes asked as True

    The caller has checked the item still waits and holds the locks lock_bank_transactions takes. A
    row of an imported file leaves no bank transaction behind: it is deleted once its ledger
    transaction is written, which carries the file's import and the bank ID the file gave it. Its
    date is checked like any entered by hand, since it isn't the bank's own

    Returns:
        The ledger transaction

    Raises:
        HTTPException 403: The installed allowance check refused one more stored transaction
        HTTPException 404: The transfer counterparty isn't visible to the user
        HTTPException 409: The account already holds the bank transaction an imported row names
        HTTPException 422: A value fails the checks a new transaction passes, or an imported row is
            dated on a day its account's bank supplies
    """
    is_file_row = record.source == ReviewItemSource.FILE
    if is_file_row:
        await refuse_days_a_bank_supplies(db, user, [(account.id, entry.dt)])
    txn = await insert_transaction(
        db,
        user,
        account,
        CreateTransactionRequest(account_id=account.id, currency=account.currency, **entry.model_dump()),
        rebuild_balances=rebuild_balances,
        asked=asked,
    )
    if is_file_row:
        await _carry_file_row_into_ledger(db, record, txn)
        return txn
    record.disposition = BankTransactionDisposition.ACCEPTED
    record.rule_fill = record.rules_version = None
    record.transaction_id = txn.id
    record.aligned_date = record.observed_date
    record.aligned_amount = record.observed_amount
    await db.flush()
    return txn


async def mark_dismissals(db: AsyncSession, user_id: uuid.UUID, *, any_file_row: bool) -> None:
    """Mark the user's data after dismissals, without committing

    A bank item's dismissal changes none of the ledger, so the data mark an import's undo compares with
    stays where it was. A dismissed row of an imported file is a decision about that import, and an undo
    would bring back none of it, so the mark moves and the import can no longer be undone
    """
    if any_file_row:
        await mark_user_cache_changed(db, user_id)
    else:
        await mark_user_status_changed(db, user_id)


async def write_dismissal(db: AsyncSession, record: BankTransaction) -> None:
    """Dismiss a locked new item, keeping only its identity, without committing

    The caller has checked the item still waits and holds the locks lock_bank_transactions takes. A row
    of an imported file is deleted, since it has no bank identity to keep
    """
    if record.source == ReviewItemSource.FILE:
        await db.delete(record)
        await db.flush()
        return
    record.disposition = BankTransactionDisposition.DISMISSED
    for column in (*OBSERVATION_COLUMNS, "rule_fill", "rules_version"):
        setattr(record, column, None)
    await db.flush()


async def _carry_file_row_into_ledger(db: AsyncSession, record: BankTransaction, txn: Transaction) -> None:
    """Stamp the ledger transaction with the import and bank ID of the file row it came from, then delete the row

    Raises:
        HTTPException 409: The account already holds a transaction with that bank ID, which another
            import or an earlier add wrote
    """
    txn.import_run_id = record.import_run_id
    txn.bank_transaction_hash = record.bank_transaction_hash
    try:
        await db.flush()
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_ALREADY_IN_LEDGER_DETAIL) from error
    await db.delete(record)
    await db.flush()


def _bank_update(bank: dict[str, Any], parts: list[TransactionPartEntry] | None) -> UpdateTransactionRequest:
    """Build the edit writing the bank's values, with a split transaction's parts when they're sent

    Parts left out stay as they are, so the edit names them only when they are sent
    """
    return UpdateTransactionRequest(**bank, **({"parts": parts} if parts is not None else {}))


async def _ledger_response(db: AsyncSession, record: BankTransaction) -> TransactionResponse:
    """Return the ledger transaction an item already decided names, as it stands"""
    return await get_transaction_response(db, await db.get_one(Transaction, record.transaction_id))


async def _commit_with_response(db: AsyncSession, txn: Transaction) -> TransactionResponse:
    """Commit the decision and return the ledger transaction it leaves

    The response is built before committing, since a delete of the account may take the row the
    moment this commits
    """
    await db.flush()
    await db.refresh(txn)
    response = await get_transaction_response(db, txn)
    await db.commit()
    return response


def _refuse_unless_in_ledger(record: BankTransaction) -> None:
    """Refuse a decision on a correction or removal for an item still waiting to be added, or dismissed

    Raises:
        HTTPException 409: The item isn't in the ledger
    """
    if record.disposition != BankTransactionDisposition.ACCEPTED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_NOT_IN_LEDGER_DETAIL)


async def _lock_review_item(db: AsyncSession, user: User, item_id: uuid.UUID) -> tuple[BankTransaction, Account, list[BankAccountLink]]:
    """Lock the bank transaction an item id names, as _lock_bank_transaction does

    Raises:
        HTTPException 404: The item isn't one of the user's, or is gone, withdrawn by the bank or
            removed from the ledger
    """
    return await _lock_bank_transaction(db, user, BankTransaction.id == item_id, REVIEW_ITEM_NOT_FOUND)


async def _lock_bank_transaction(
    db: AsyncSession, user: User, which: ColumnElement[bool], not_found_detail: str
) -> tuple[BankTransaction, Account, list[BankAccountLink]]:
    """Lock the one bank transaction of the user's own that meets a condition, as lock_bank_transactions does

    Args:
        db: Active database session
        user: The user acting
        which: The condition picking out the one bank transaction
        not_found_detail: Why there is nothing to lock, as the caller names what it looked for

    Returns:
        The bank transaction and its account, and the account's links, for a lift to take

    Raises:
        HTTPException 404: No bank transaction of the user's own meets the condition
    """
    rows, links = await lock_bank_transactions(db, user, which)
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=not_found_detail)
    record, account = rows[0]
    return record, account, links


async def lock_bank_transactions(
    db: AsyncSession, user: User, which: ColumnElement[bool]
) -> tuple[list[tuple[BankTransaction, Account]], list[BankAccountLink]]:
    """Lock the user's bank transactions on their own personal accounts that meet a condition, in id order, after their links

    The connections and links come first, as every writer takes them, since adding or dismissing may
    lift an account's review pause and queue its sync. A bank transaction's account never changes,
    so the accounts are read before anything is locked. A request that waited on a lock reads each
    bank transaction as the write before it left it, and one that write deleted is left out. The
    accounts themselves aren't locked, so they stay free for the requests that lock them

    Args:
        db: Active database session
        user: The user acting
        which: The condition picking out the bank transactions

    Returns:
        Each bank transaction with its account, in id order, and the accounts' links, for a lift to take
    """
    own = [which, own_personal_account_condition(user.id)]
    account_ids = list(
        await db.scalars(select(BankTransaction.account_id).join(Account, Account.id == BankTransaction.account_id).where(*own).distinct())
    )
    if not account_ids:
        return [], []

    # A row of an imported file names the import that wrote it, and adding it stamps the ledger
    # transaction with that import. The import is held against deletion first, before anything else,
    # since the cleanup and an undo take it before the rows it names. A row whose import went meanwhile
    # reads as having none once the rows are read again below
    run_ids = sorted(
        await db.scalars(
            select(BankTransaction.import_run_id)
            .join(Account, Account.id == BankTransaction.account_id)
            .where(*own, BankTransaction.import_run_id.is_not(None))
            .distinct()
        )
    )
    if run_ids:
        await db.execute(select(ImportRun.id).where(ImportRun.id.in_(run_ids)).order_by(ImportRun.id).with_for_update(key_share=True))
    links = await lock_account_links(db, account_ids)

    # Read again under their own locks, since they may have changed or gone while the links were locked
    rows = await db.execute(
        select(BankTransaction, Account)
        .join(Account, Account.id == BankTransaction.account_id)
        .where(*own)
        .order_by(BankTransaction.id)
        .with_for_update(of=BankTransaction)
        .execution_options(populate_existing=True)
    )
    return [(record, account) for record, account in rows], links
