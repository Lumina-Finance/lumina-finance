"""Transaction related-entity validation services"""

import uuid
from collections.abc import Collection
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
    *,
    stored_ids: Collection[uuid.UUID] = (),
) -> Category:
    """Ensure a transaction can use the requested category

    A transaction may use the categories built into the app and the user's own. One filed under any other,
    such as a category of a group, keeps it until the user picks another

    Args:
        db: Active database session
        category_id: Category identifier submitted on the transaction
        user_id: User identifier creating or updating the transaction
        stored_ids: Categories the transaction or its parts are already filed under

    Returns:
        Category row the transaction may use, so callers can read its kind without a second lookup

    Raises:
        HTTPException: Category is missing, or isn't built in, the user's own or already stored
    """
    query = select(Category).where(Category.id == category_id)
    if category_id not in stored_ids:
        query = query.where(Category.is_system.is_(True) | ((Category.owner_id == user_id) & (Category.group_id.is_(None))))
    category = (await db.execute(query)).scalar_one_or_none()
    if not category:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Category not found")
    return category


async def validate_transaction_merchant_access(
    db: AsyncSession,
    merchant_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    stored_ids: Collection[uuid.UUID | None] = (),
) -> None:
    """Ensure a transaction can use the requested merchant

    A transaction may use the merchants built into the app and the user's own. One naming any other,
    such as a merchant of a group, keeps it until the user picks another

    Args:
        db: Active database session
        merchant_id: Merchant identifier submitted on the transaction
        user_id: User identifier creating or updating the transaction
        stored_ids: Merchants the transaction or its parts already name

    Raises:
        HTTPException: Merchant is missing, or isn't built in, the user's own or already stored
    """
    if merchant_id in stored_ids:
        return
    query = select(Merchant.id).where(
        Merchant.id == merchant_id,
        Merchant.is_system.is_(True) | ((Merchant.owner_id == user_id) & (Merchant.group_id.is_(None))),
    )
    if await db.scalar(query) is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Merchant not found")


async def get_valid_transaction_tag_ids(
    db: AsyncSession,
    user_id: uuid.UUID,
    tag_ids: list[uuid.UUID],
    *,
    stored_ids: Collection[uuid.UUID] = (),
) -> list[uuid.UUID]:
    """Return tag identifiers a transaction can safely attach

    The submitted tag list is deduplicated while preserving order. A transaction takes the user's own
    tags and keeps any other it already has, such as a group's. Any other tag rejects the whole request

    Args:
        db: Active database session
        user_id: User identifier creating or updating the transaction
        tag_ids: Tag identifiers submitted on the transaction
        stored_ids: Tags the transaction or its parts already have

    Returns:
        Deduplicated tag identifiers that preserve the submitted order

    Raises:
        HTTPException: At least one tag is missing, or is neither the user's own nor already stored
    """
    # Deduplicate to avoid attaching the same tag more than once
    unique_tag_ids = list(dict.fromkeys(tag_ids))
    new_tag_ids = set(unique_tag_ids) - set(stored_ids)
    own_tags = select(Tag.id).where(Tag.id.in_(new_tag_ids), Tag.owner_id == user_id, Tag.group_id.is_(None))
    if set(await db.scalars(own_tags)) != new_tag_ids:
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
