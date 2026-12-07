"""Asking the installed allowance check before a user adds a record or uses a feature, and refusing on its no"""

import hashlib
import uuid
from collections.abc import Callable, Iterable

from fastapi import HTTPException, status
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind, AllowanceRequest, Refusal, find_refusal, is_allowance_check_installed
from app.models.account import Account, TaxAdvantagedCategory, TaxAdvantagedCategoryLimit
from app.models.bank_connection import BankConnection
from app.models.budget import BaseBudget
from app.models.category import Category
from app.models.import_rule import ImportRule
from app.models.import_run import ImportRunSource
from app.models.merchant import Merchant
from app.models.saved_insights_range import SavedInsightsRange
from app.models.tag import Tag
from app.models.transaction import BALANCE_TRANSACTION, Transaction

# The namespace separates this protocol's lock inputs from other advisory lock protocols
_ALLOWANCE_LOCK_NAMESPACE = b"lumina:allowance:"

# What each record kind counts as held: the rows the user owns alone, never one owned through a group
HELD_QUERIES: dict[AllowanceKind, Callable[[uuid.UUID], Select]] = {
    AllowanceKind.ACCOUNT: lambda user_id: select(func.count()).select_from(Account).where(Account.owner_id == user_id),
    AllowanceKind.BUDGET: lambda user_id: select(func.count()).select_from(BaseBudget).where(BaseBudget.owner_id == user_id),
    AllowanceKind.CATEGORY: lambda user_id: (
        select(func.count()).select_from(Category).where(Category.owner_id == user_id, Category.group_id.is_(None))
    ),
    AllowanceKind.TAG: lambda user_id: select(func.count()).select_from(Tag).where(Tag.owner_id == user_id, Tag.group_id.is_(None)),
    AllowanceKind.MERCHANT: lambda user_id: (
        select(func.count()).select_from(Merchant).where(Merchant.owner_id == user_id, Merchant.group_id.is_(None))
    ),
    AllowanceKind.IMPORT_RULE: lambda user_id: select(func.count()).select_from(ImportRule).where(ImportRule.owner_id == user_id),
    AllowanceKind.TAX_ADVANTAGED_CATEGORY: lambda user_id: (
        select(func.count())
        .select_from(TaxAdvantagedCategory)
        .where(TaxAdvantagedCategory.category_owner_user_id == user_id, TaxAdvantagedCategory.group_id.is_(None))
    ),
    # A category holds one limit a year, so the total stays small and is counted across the user's categories
    AllowanceKind.TAX_ADVANTAGED_CATEGORY_LIMIT: lambda user_id: (
        select(func.count())
        .select_from(TaxAdvantagedCategoryLimit)
        .join(TaxAdvantagedCategory, TaxAdvantagedCategory.id == TaxAdvantagedCategoryLimit.tax_advantaged_category_id)
        .where(TaxAdvantagedCategory.category_owner_user_id == user_id, TaxAdvantagedCategory.group_id.is_(None))
    ),
    AllowanceKind.SAVED_INSIGHTS_RANGE: lambda user_id: (
        select(func.count()).select_from(SavedInsightsRange).where(SavedInsightsRange.user_id == user_id)
    ),
    AllowanceKind.BANK_CONNECTION: lambda user_id: select(func.count()).select_from(BankConnection).where(BankConnection.owner_id == user_id),
    # An account has an owner or a group and never both, so the owner's accounts are the ones owned alone.
    # A split transaction counts once, as the one bank line it is, and its parts, at most
    # MAX_SPLIT_PARTS stored rows each, don't count
    AllowanceKind.TRANSACTION: lambda user_id: (
        select(func.count())
        .select_from(Transaction)
        .join(Account, Account.id == Transaction.account_id)
        .where(Account.owner_id == user_id, BALANCE_TRANSACTION)
    ),
}

# The rows kind each importer's run is counted under: a move from another app apart from a bank's file or a CSV file
IMPORT_ROW_KINDS: dict[ImportRunSource, AllowanceKind] = {
    ImportRunSource.GENERIC: AllowanceKind.IMPORT_ROWS,
    ImportRunSource.OFX: AllowanceKind.IMPORT_ROWS,
    ImportRunSource.QIF: AllowanceKind.IMPORT_ROWS,
    ImportRunSource.FIREFLY: AllowanceKind.MIGRATION_ROWS,
    ImportRunSource.ACTUAL_BUDGET: AllowanceKind.MIGRATION_ROWS,
}


# The feature kinds, each asked about before the feature is used rather than before a record is added
FEATURES: tuple[AllowanceKind, ...] = (AllowanceKind.BANK_SYNC, AllowanceKind.INSIGHTS, AllowanceKind.FOREIGN_CURRENCIES)


def is_asked_about(group_id: uuid.UUID | None) -> bool:
    """Return whether a record is asked about, which a record owned through a group never is

    The one place a group-owned record is left out of every ask

    Args:
        group_id: The group the record would belong to, or None for a record the user owns alone
    """
    return group_id is None


def _refuse(refusal: Refusal) -> HTTPException:
    """Return the 403 that shows the user the check's own sentence"""
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=refusal.reason)


async def find_feature_refusal(user_id: uuid.UUID, kind: AllowanceKind) -> Refusal | None:
    """Ask whether a user may use a feature, and return the refusal or None when they may

    Args:
        user_id: The user using the feature
        kind: The feature
    """
    return await find_refusal(AllowanceRequest(user_id=user_id, kind=kind, held=None, adding=0))


async def find_export_refusal(user_id: uuid.UUID, kind: AllowanceKind, adding: int) -> Refusal | None:
    """Ask whether a user may start an export, and return the refusal or None when they may

    Args:
        user_id: The user exporting
        kind: An export kind
        adding: What the export counts as, such as 1 for a full export, or 0 to ask only whether exporting is paused
    """
    return await find_refusal(AllowanceRequest(user_id=user_id, kind=kind, held=None, adding=adding))


async def list_granted_features(user_id: uuid.UUID) -> list[AllowanceKind]:
    """Return the features the installed check lets a user use, in the order FEATURES lists them, or all of them when no check is installed

    Args:
        user_id: The signed-in user
    """
    return [kind for kind in FEATURES if await find_feature_refusal(user_id, kind) is None]


async def require_feature(user_id: uuid.UUID, kind: AllowanceKind) -> None:
    """Refuse a user who may not use a feature

    Raises:
        HTTPException 403: The installed check refused, with its reason as the detail
    """
    refusal = await find_feature_refusal(user_id, kind)
    if refusal is not None:
        raise _refuse(refusal)


async def require_export(user_id: uuid.UUID, kind: AllowanceKind, adding: int) -> None:
    """Refuse a user who may not start an export, before any row is read

    Raises:
        HTTPException 403: The installed check refused, with its reason as the detail
    """
    refusal = await find_export_refusal(user_id, kind, adding)
    if refusal is not None:
        raise _refuse(refusal)


async def require_allowance(
    db: AsyncSession,
    user_id: uuid.UUID,
    kind: AllowanceKind,
    *,
    adding: int = 1,
    group_id: uuid.UUID | None = None,
) -> None:
    """Refuse a user who may not add more records of a kind, counting what they hold in the request's own session

    The user's holdings of the kind are locked until the transaction ends, so two requests adding at
    the limit cannot both pass. Nothing is counted or locked when no check is installed

    Args:
        db: The request's session, under the user's row-level security
        user_id: The user adding
        kind: A record kind, not a feature
        adding: How many records are about to be added at once
        group_id: The group the record would belong to, which exempts it, since a record owned
            through a group is never asked about

    Raises:
        HTTPException 403: The installed check refused, with its reason as the detail
    """
    if not is_asked_about(group_id) or not is_allowance_check_installed():
        return

    digest = hashlib.blake2b(_ALLOWANCE_LOCK_NAMESPACE + user_id.bytes + kind.value.encode(), digest_size=8).digest()
    await db.execute(select(func.pg_advisory_xact_lock(int.from_bytes(digest, byteorder="big", signed=True))))
    refusal = await find_record_refusal(db, user_id, kind, adding=adding, group_id=group_id)
    if refusal is not None:
        raise _refuse(refusal)


async def require_stored_transactions(db: AsyncSession, user_id: uuid.UUID, group_ids: Iterable[uuid.UUID | None]) -> None:
    """Refuse a user who may not store the transactions one write adds together, asked once for them all

    A write adding many transactions asks here before its first, so it makes one ask however many it
    adds and a refusal leaves every one of them unwritten

    Args:
        db: The request's session, under the user's row-level security
        user_id: The user adding
        group_ids: The group each transaction's account belongs to, None for an account the user owns
            alone. A transaction going to a group's account is never asked about

    Raises:
        HTTPException 403: The installed check refused, with its reason as the detail
    """
    adding = sum(1 for group_id in group_ids if is_asked_about(group_id))
    if adding:
        await require_allowance(db, user_id, AllowanceKind.TRANSACTION, adding=adding)


async def find_record_refusal(
    db: AsyncSession,
    user_id: uuid.UUID,
    kind: AllowanceKind,
    *,
    adding: int = 1,
    group_id: uuid.UUID | None = None,
) -> Refusal | None:
    """Ask whether a user may add more records of a kind, and return the refusal or None when they may

    Counts what the user holds and locks nothing, so it tells a page whether an add would be
    refused. An add itself goes through require_allowance, which holds the count until it commits

    Args:
        db: The request's session, under the user's row-level security
        user_id: The user adding
        kind: A record kind, not a feature
        adding: How many records are about to be added at once
        group_id: The group the record would belong to, which exempts it
    """
    if not is_asked_about(group_id) or not is_allowance_check_installed():
        return None
    held = await db.scalar(HELD_QUERIES[kind](user_id))
    return await find_refusal(AllowanceRequest(user_id=user_id, kind=kind, held=held, adding=adding))


async def find_import_rows_refusal(user_id: uuid.UUID, source: ImportRunSource, rows: int) -> Refusal | None:
    """Ask whether an import run may add the rows it states, and return the refusal or None when it may

    The app keeps no count of rows over time, so the check is told only how many this run adds and
    keeps the rest itself

    Args:
        user_id: The user importing
        source: The importer opening the run, which decides whether the rows are an import's or a migration's
        rows: The rows the run states it will add, duplicates of existing transactions included, or 0
            to ask whether the kind is paused whatever the size
    """
    return await find_refusal(AllowanceRequest(user_id=user_id, kind=IMPORT_ROW_KINDS[source], held=None, adding=rows))


async def require_import_rows(user_id: uuid.UUID, source: ImportRunSource, rows: int) -> None:
    """Refuse a user whose import run may not add the rows it states, asked once when the run opens

    Args:
        user_id: The user importing
        source: The importer opening the run
        rows: The rows the run states it will add

    Raises:
        HTTPException 403: The installed check refused, with its reason as the detail
    """
    refusal = await find_import_rows_refusal(user_id, source, rows)
    if refusal is not None:
        raise _refuse(refusal)
