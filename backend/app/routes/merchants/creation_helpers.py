"""Merchant creation helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.merchant import Merchant
from app.routes.merchants.access_helpers import (
    NAME_TAKEN_DETAIL,
    require_default_category_available,
    require_group_member,
    require_merchant_name_available,
)
from app.schemas.merchant import CreateMerchantRequest
from app.services.allowance.require import require_allowance
from app.services.cache_state import mark_cache_changed_for_scope
from app.statement_timeout import limit_lock_waits

# What PostgreSQL reports for a row a unique index refuses
_UNIQUE_VIOLATION_SQLSTATE = "23505"


async def create_merchant_for_user(
    db: AsyncSession,
    user_id: uuid.UUID,
    data: CreateMerchantRequest,
) -> Merchant:
    """Create a personal or group merchant for a user

    Args:
        db: Active database session
        user_id: Authenticated user identifier
        data: Merchant creation payload

    Returns:
        Newly created merchant

    Raises:
        HTTPException: Group is inaccessible, merchant name already exists, or default category is invalid
    """
    await limit_lock_waits(db)
    group_id = data.group_id
    if group_id is not None:
        await require_group_member(db, group_id, user_id)

    await require_merchant_name_available(db, data.name, user_id, group_id)
    await require_default_category_available(db, user_id, group_id, data.default_category_id)
    await require_allowance(db, user_id, AllowanceKind.MERCHANT, group_id=group_id)

    merchant = Merchant(
        owner_id=user_id,
        group_id=group_id,
        name=data.name,
        default_category_id=data.default_category_id,
    )
    db.add(merchant)

    # Mark the merchant scope stale before committing the newly created merchant
    try:
        await mark_cache_changed_for_scope(db, user_id=merchant.owner_id, group_id=merchant.group_id)
        await db.commit()
    except IntegrityError as error:
        # Any other clash is not about the name, such as a default category deleted at the same moment
        if getattr(error.orig, "sqlstate", None) != _UNIQUE_VIOLATION_SQLSTATE:
            raise
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NAME_TAKEN_DETAIL) from error

    await db.refresh(merchant)
    return merchant
