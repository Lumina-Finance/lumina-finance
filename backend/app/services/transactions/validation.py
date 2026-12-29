"""Transaction related-entity validation services"""

import uuid
from datetime import date, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.base import AccountType, PermissionLevel, TransferCounterpartyScope
from app.models.category import Category
from app.models.currency import Currency
from app.models.merchant import Merchant
from app.models.tag import Tag
from app.models.user import User
from app.permissions import check_account_access
from app.services.categories.transfer_rules import (
    BALANCE_ADJUSTMENT_CATEGORY_NAME,
    does_category_record_counterparty_account,
)
from app.utils.dates import resolve_timezone

_FX_RATE_REQUIRED_DETAIL = "fx_rate is required when transaction currency differs from account currency"

COUNTERPARTY_NOT_ALLOWED_DETAIL = "This category does not record a counterparty account"

ADJUSTMENT_ONLY_ACCOUNT_TYPES = frozenset({AccountType.PROPERTY, AccountType.VEHICLE})

ADJUSTMENT_ONLY_DETAIL = "Property and vehicle accounts only take balance adjustments"


def refuse_unless_balance_adjustment(account: Account, category: Category) -> None:
    """Refuse a transaction on a property or vehicle account unless it is a balance adjustment

    These accounts hold an asset's value rather than money that moves, so their balance changes only
    through the system Balance Adjustment category

    Args:
        account: Account the transaction ends up in
        category: Category the transaction ends up with

    Raises:
        HTTPException: The account is a property or vehicle and the category is not Balance Adjustment
    """
    if account.account_type not in ADJUSTMENT_ONLY_ACCOUNT_TYPES:
        return
    if category.is_system and category.name == BALANCE_ADJUSTMENT_CATEGORY_NAME:
        return

    raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=ADJUSTMENT_ONLY_DETAIL)


def refuse_value_change_after_today(account: Account, dt: date, user: User) -> None:
    """Refuse dating a property or vehicle's value change after the user's today

    The account shows its value as of today, so a later change is left out of the value the user sees
    and updates, then counts on top of it once its day comes

    Args:
        account: Account the transaction ends up in
        dt: Date the transaction ends up with
        user: The user making the change

    Raises:
        HTTPException: The account is a property or vehicle and the date is after the user's today
    """
    if account.account_type not in ADJUSTMENT_ONLY_ACCOUNT_TYPES or dt <= datetime.now(resolve_timezone(user.tz)).date():
        return

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail="A property or vehicle's value can't change on a date after today",
    )


async def validate_transaction_currency_exists(db: AsyncSession, currency: str) -> None:
    """Ensure a transaction currency code is configured

    The transaction amount may be stored in a receipt currency that differs
    from the account currency, but the submitted currency code still needs to
    exist before the transaction row can be persisted

    Args:
        db: Active database session
        currency: Currency code submitted on the transaction

    Raises:
        HTTPException: Currency code is not configured
    """
    # Confirm the transaction currency exists before storing the transaction
    result = await db.execute(select(Currency).where(Currency.id == currency))
    if not result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid currency code")


def validate_transaction_fx_rate_for_account_currency(
    transaction_currency: str,
    account_currency: str,
    fx_rate: float | None,
) -> None:
    """Ensure cross-currency transactions include an FX rate

    A new transaction can use a currency different from its account currency
    only when the request supplies an FX rate

    Args:
        transaction_currency: Currency stored on the transaction
        account_currency: Currency configured on the account
        fx_rate: Submitted FX rate

    Raises:
        HTTPException: Cross-currency transaction is missing an FX rate
    """
    if transaction_currency == account_currency:
        return
    if fx_rate is not None:
        return

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=_FX_RATE_REQUIRED_DETAIL,
    )


def validate_transaction_move_keeps_currency(transaction_currency: str, account_currency: str) -> None:
    """Refuse moving a transaction into an account that holds another currency

    A move keeps the transaction's amount, so a different-currency account would
    take that amount as if it were its own currency and show a wrong balance

    Args:
        transaction_currency: Currency stored on the transaction
        account_currency: Currency configured on the account it would move to

    Raises:
        HTTPException: The account holds a different currency
    """
    if transaction_currency == account_currency:
        return

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=f"This transaction can't move to a {account_currency} account: only {transaction_currency} accounts can hold it",
    )


async def validate_transaction_category_access(
    db: AsyncSession,
    category_id: uuid.UUID,
    user_id: uuid.UUID,
    group_id: uuid.UUID | None = None,
) -> Category:
    """Ensure a transaction can use the requested category

    Personal-account transactions may use system categories and the user's own
    personal categories. Group-account transactions may also use categories
    owned by the account's group. Categories from another user's personal scope
    or an unrelated group are rejected

    Args:
        db: Active database session
        category_id: Category identifier submitted on the transaction
        user_id: User identifier creating or updating the transaction
        group_id: Optional group identifier from the transaction account

    Returns:
        Category row the transaction may use, so callers can read its kind without a second lookup

    Raises:
        HTTPException: Category is missing or outside the transaction account scope
    """
    # Build a category lookup that accepts only categories valid for the transaction account scope
    query = select(Category).where(Category.id == category_id)
    if group_id is not None:
        query = query.where(
            Category.is_system.is_(True) | ((Category.owner_id == user_id) & (Category.group_id.is_(None))) | (Category.group_id == group_id),
        )
    else:
        query = query.where(
            Category.is_system.is_(True) | ((Category.owner_id == user_id) & (Category.group_id.is_(None))),
        )

    # Confirm the category exists inside the transaction account scope
    category = (await db.execute(query)).scalar_one_or_none()
    if not category:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Category not found")
    return category


async def validate_transaction_merchant_access(
    db: AsyncSession,
    merchant_id: uuid.UUID,
    user_id: uuid.UUID,
    group_id: uuid.UUID | None = None,
) -> None:
    """Ensure a transaction can use the requested merchant

    Every transaction may use a system merchant, since those ship with the app.
    Personal-account transactions may otherwise use only the user's personal
    merchants. Group-account transactions may also use merchants owned by the
    account's group. Merchants from another user's personal scope or an
    unrelated group are rejected

    Args:
        db: Active database session
        merchant_id: Merchant identifier submitted on the transaction
        user_id: User identifier creating or updating the transaction
        group_id: Optional group identifier from the transaction account

    Raises:
        HTTPException: Merchant is missing or outside the transaction account scope
    """
    # Build a merchant lookup that accepts only merchants valid for the transaction account scope
    query = select(Merchant).where(Merchant.id == merchant_id)
    if group_id is not None:
        query = query.where(
            Merchant.is_system.is_(True) | ((Merchant.owner_id == user_id) & (Merchant.group_id.is_(None))) | (Merchant.group_id == group_id),
        )
    else:
        query = query.where(
            Merchant.is_system.is_(True) | ((Merchant.owner_id == user_id) & (Merchant.group_id.is_(None))),
        )

    # Confirm the merchant exists inside the transaction account scope
    if not (await db.execute(query)).scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Merchant not found")


async def get_valid_transaction_tag_ids(
    db: AsyncSession,
    user_id: uuid.UUID,
    tag_ids: list[uuid.UUID],
    group_id: uuid.UUID | None = None,
) -> list[uuid.UUID]:
    """Return tag identifiers a transaction can safely attach

    The submitted tag list is deduplicated while preserving order. Personal
    accounts may attach the user's personal tags, while group accounts may also
    attach tags owned by the account's group. Any missing or out-of-scope tag
    rejects the whole request

    Args:
        db: Active database session
        user_id: User identifier creating or updating the transaction
        tag_ids: Tag identifiers submitted on the transaction
        group_id: Optional group identifier from the transaction account

    Returns:
        Deduplicated tag identifiers that preserve the submitted order

    Raises:
        HTTPException: At least one tag is missing or outside the transaction account scope
    """
    # Deduplicate to avoid attaching the same tag more than once
    unique_tag_ids = list(dict.fromkeys(tag_ids))
    tag_filter = (Tag.owner_id == user_id) & (Tag.group_id.is_(None))
    if group_id is not None:
        tag_filter = tag_filter | (Tag.group_id == group_id)

    # Fetch tags visible in the transaction account's personal or group scope
    result = await db.execute(
        select(Tag.id).where(Tag.id.in_(unique_tag_ids), tag_filter),
    )
    found_tag_ids = set(result.scalars().all())
    if found_tag_ids != set(unique_tag_ids):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Tag not found")
    return unique_tag_ids


async def validate_transaction_counterparty_account(
    db: AsyncSession,
    user_id: uuid.UUID,
    category: Category,
    account_id: uuid.UUID,
    counterparty_account_id: uuid.UUID | None,
    counterparty_account_scope: TransferCounterpartyScope | None,
) -> None:
    """Ensure the recorded counterparty account of a transfer agrees with its category

    Args:
        db: Active database session
        user_id: User identifier creating or updating the transaction
        category: Category the transaction ends up using
        account_id: Account the transaction is recorded in
        counterparty_account_id: Counterparty account, set only when the scope is tracked
        counterparty_account_scope: Where the counterparty sits, or None when nothing is recorded

    Raises:
        HTTPException: The answer is missing, contradicts itself, or points at an unusable account
    """
    if not does_category_record_counterparty_account(category):
        if counterparty_account_scope is not None or counterparty_account_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=COUNTERPARTY_NOT_ALLOWED_DETAIL,
            )
        return

    # Editing answers the question as much as creating does, so a transfer recorded before the field
    # existed has to say who its counterparty is before any other change to it is accepted
    if counterparty_account_scope is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A transfer must record its counterparty account",
        )

    if counterparty_account_scope == TransferCounterpartyScope.OUTSIDE:
        if counterparty_account_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="counterparty_account_id is not allowed when the money left the tracked accounts",
            )
        return

    if counterparty_account_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="counterparty_account_id is required when the counterparty is a tracked account",
        )
    if counterparty_account_id == account_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A transfer cannot record its own account as its counterparty",
        )

    # Read access is enough, since recording an account writes nothing to it. Archived
    # accounts stay recordable, because archiving happens after the money moved
    await check_account_access(db, counterparty_account_id, user_id, PermissionLevel.READ, lock_against_delete=True)
