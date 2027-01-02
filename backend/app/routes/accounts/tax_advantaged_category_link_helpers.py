"""Account tax-advantaged category link validation helpers"""

import uuid
from collections.abc import Mapping
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, TaxAdvantagedCategory
from app.models.base import AccountKind, AccountType, TaxTreatment
from app.schemas.account import CreateAccountRequest
from app.services.transactions.validation import ADJUSTMENT_ONLY_ACCOUNT_TYPES


async def validate_create_account_tax_advantaged_category_link(
    db: AsyncSession,
    data: CreateAccountRequest,
    owner_id: uuid.UUID,
) -> None:
    """Validate tax-advantaged category linking for account creation

    Args:
        db: Active database session
        data: Account creation request body
        owner_id: User who will own the account

    Raises:
        HTTPException: Tax-advantaged category is missing, inaccessible, or incompatible with the account
    """
    await validate_tax_advantaged_category_link(
        db,
        data.tax_advantaged_category_id,
        account_kind=AccountKind(data.account_kind),
        account_type=AccountType(data.account_type),
        currency=data.currency,
        owner_id=owner_id,
    )


async def validate_update_account_tax_advantaged_category_link(
    db: AsyncSession,
    account: Account,
    updates: Mapping[str, Any],
    user_id: uuid.UUID,
) -> None:
    """Validate tax-advantaged category linking for account updates

    A category counts the contributions of every account linked to it, and sharing one of those accounts
    shares nothing of the category. So only the owner links or unlinks their account

    Args:
        db: Active database session
        account: Account being updated
        updates: Explicit fields from the account update request
        user_id: User updating the account

    Raises:
        HTTPException: The user doesn't own the account, or the tax-advantaged category is missing,
            inaccessible, or incompatible with the account
    """
    # An account keeps a link made before today's rules, such as one to a group's category or on a property,
    # so every other edit still saves
    if "tax_advantaged_category_id" not in updates or updates["tax_advantaged_category_id"] == account.tax_advantaged_category_id:
        return

    if account.owner_id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only an account's owner can change its tax-advantaged category")

    await validate_tax_advantaged_category_link(
        db,
        updates["tax_advantaged_category_id"],
        account_kind=account.account_kind,
        account_type=account.account_type,
        currency=account.currency,
        owner_id=account.owner_id,
    )


async def validate_tax_advantaged_category_link(
    db: AsyncSession,
    tax_advantaged_category_id: uuid.UUID | None,
    *,
    account_kind: AccountKind,
    account_type: AccountType,
    currency: str,
    owner_id: uuid.UUID,
) -> None:
    """Validate that an account can link to a tax-advantaged category

    Args:
        db: Active database session
        tax_advantaged_category_id: Tax-advantaged category identifier to link, or None to leave the account unlinked
        account_kind: Account kind for the account being created or updated
        account_type: Account type for the account being created or updated
        currency: Account currency code
        owner_id: The account's owner, who must own the category too

    Raises:
        HTTPException: Tax-advantaged category is missing, inaccessible, or incompatible with the account
    """
    if tax_advantaged_category_id is None:
        return

    if account_kind != AccountKind.ASSET:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Tax-advantaged categories can only be linked to asset accounts",
        )
    if account_type in ADJUSTMENT_ONLY_ACCOUNT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Tax-advantaged categories can't be linked to property or vehicle accounts",
        )

    # Fetch the tax-advantaged category so account-link validation can check ownership, scope, and currency
    tax_advantaged_category = await db.get(TaxAdvantagedCategory, tax_advantaged_category_id)
    if not tax_advantaged_category or tax_advantaged_category.tax_treatment == TaxTreatment.TAXABLE:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid tax-advantaged category")

    if tax_advantaged_category.currency != currency:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Tax-advantaged category currency must match account currency",
        )

    if tax_advantaged_category.group_id is not None or tax_advantaged_category.category_owner_user_id != owner_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid tax-advantaged category")
