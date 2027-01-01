"""Base budget permission revoke helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BudgetPermission
from app.routes.base_budgets.permissions.grant_helpers import NOT_OWN_BUDGET_DETAIL
from app.services.budgets.access import get_own_base_budget
from app.services.cache_state import mark_base_budgets_changed


async def revoke_base_budget_permission_for_owner(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    permission_id: uuid.UUID,
    user_id: uuid.UUID,
) -> None:
    """Take back the access someone has to one of the user's base budgets through a group

    Args:
        db: Active database session
        base_budget_id: Base budget identifier from the route path
        permission_id: Budget permission identifier from the route path
        user_id: Authenticated user making the change

    Raises:
        HTTPException: The base budget isn't the user's own, or the permission is missing
    """
    await get_own_base_budget(db, base_budget_id, user_id, not_own_detail=NOT_OWN_BUDGET_DETAIL)

    # Fetch the permission row within the base budget so revocation cannot cross budget boundaries
    permission = await db.scalar(
        select(BudgetPermission).where(BudgetPermission.id == permission_id, BudgetPermission.base_budget_id == base_budget_id)
    )
    if permission is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Permission not found")

    # Marked while the permission still names the group, whose members may be losing their last way in
    await mark_base_budgets_changed(db, [base_budget_id])
    await db.delete(permission)
    await db.commit()
