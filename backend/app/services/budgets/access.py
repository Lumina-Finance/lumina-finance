"""Budget access service"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import PermissionLevel
from app.models.budget import BaseBudget
from app.permissions import check_base_budget_access


async def get_own_base_budget(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    not_own_detail: str,
) -> BaseBudget:
    """Return one of the user's own base budgets, for what only an owner may do

    Args:
        db: Active database session
        base_budget_id: Base budget identifier from the request
        user_id: User acting on the base budget
        not_own_detail: Why a base budget someone else shared with the user is refused

    Returns:
        The base budget

    Raises:
        HTTPException: The base budget isn't visible to the user, or is visible but someone else's
    """
    base_budget = await check_base_budget_access(db, base_budget_id, user_id, PermissionLevel.READ)
    if base_budget.owner_id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=not_own_detail)
    return base_budget


async def lock_base_budget(db: AsyncSession, base_budget_id: uuid.UUID) -> BaseBudget:
    """Hold a base budget's row until commit and return it as it now stands, so a change that waited sees what was saved

    Args:
        db: Active database session
        base_budget_id: Base budget identifier whose access is already checked

    Returns:
        The base budget, reloaded under the lock

    Raises:
        HTTPException: The base budget was deleted since
    """
    base_budget = await db.scalar(
        select(BaseBudget).where(BaseBudget.id == base_budget_id).with_for_update().execution_options(populate_existing=True),
    )
    if base_budget is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Budget not found")
    return base_budget
