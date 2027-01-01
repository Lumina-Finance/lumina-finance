"""Budget permission checks"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import PermissionLevel
from app.models.budget import BaseBudget, Budget, BudgetPermission
from app.permissions.levels import require_granted_level


def visible_base_budget_condition(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Return the condition a base budget meets when the user owns it or its owner gave them access to it"""
    shared_base_budget_ids = select(BudgetPermission.base_budget_id).where(BudgetPermission.user_id == user_id)
    return (BaseBudget.owner_id == user_id) | BaseBudget.id.in_(shared_base_budget_ids)


async def check_base_budget_access(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    user_id: uuid.UUID,
    required_level: PermissionLevel,
) -> BaseBudget:
    """Return a base budget when the user has the required access level

    The budget's owner passes at every level. Anyone else needs a permission the owner gave them

    Args:
        db: Active database session
        base_budget_id: Base budget identifier to check
        user_id: User requesting access
        required_level: Minimum permission level required by the operation

    Returns:
        Base budget row

    Raises:
        HTTPException: Base budget is missing, inaccessible, or below the required permission level
    """
    base_budget = await _get_base_budget_or_404(db, base_budget_id)
    if base_budget.owner_id != user_id:
        granted_levels = await db.scalars(
            select(BudgetPermission.level).where(
                BudgetPermission.base_budget_id == base_budget_id,
                BudgetPermission.user_id == user_id,
            )
        )
        require_granted_level(granted_levels.all(), required_level, not_found_detail="Budget not found")
    return base_budget


async def check_budget_access(
    db: AsyncSession,
    budget_id: uuid.UUID,
    user_id: uuid.UUID,
    required_level: PermissionLevel,
) -> tuple[Budget, BaseBudget]:
    """Return a budget instance and base budget when the user has access

    Budget instances inherit permissions from their base budget. Returning both
    rows gives callers the period row and the long-lived budget metadata

    Args:
        db: Active database session
        budget_id: Budget instance identifier to check
        user_id: User requesting access
        required_level: Minimum permission level required on the base budget

    Returns:
        Budget instance and owning base budget

    Raises:
        HTTPException: Budget is missing, inaccessible, or below the required permission level
    """
    budget = await _get_budget_or_404(db, budget_id)
    base_budget = await check_base_budget_access(db, budget.base_budget_id, user_id, required_level)
    return budget, base_budget


async def _get_base_budget_or_404(db: AsyncSession, base_budget_id: uuid.UUID) -> BaseBudget:
    """Return a base budget or raise not found

    Args:
        db: Active database session
        base_budget_id: Base budget identifier to fetch

    Returns:
        Base budget row

    Raises:
        HTTPException: Base budget does not exist
    """
    base_budget_query = select(BaseBudget).where(BaseBudget.id == base_budget_id)

    # Fetch the base budget before applying ownership and permission rules
    result = await db.execute(base_budget_query)
    base_budget = result.scalar_one_or_none()
    if not base_budget:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Budget not found")
    return base_budget


async def _get_budget_or_404(db: AsyncSession, budget_id: uuid.UUID) -> Budget:
    """Return a budget instance or raise not found

    Args:
        db: Active database session
        budget_id: Budget instance identifier to fetch

    Returns:
        Budget instance row

    Raises:
        HTTPException: Budget does not exist
    """
    budget_query = select(Budget).where(Budget.id == budget_id)

    # Fetch the budget instance so access can be delegated to its base budget
    result = await db.execute(budget_query)
    budget = result.scalar_one_or_none()
    if not budget:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Budget not found")
    return budget
