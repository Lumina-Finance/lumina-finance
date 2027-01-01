"""Base budget permission listing helpers"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BudgetPermission
from app.routes.base_budgets.permissions.grant_helpers import NOT_OWN_BUDGET_DETAIL
from app.services.budgets.access import get_own_base_budget


async def get_base_budget_permissions_for_owner(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    user_id: uuid.UUID,
    filtered_user_id: uuid.UUID | None = None,
) -> list[BudgetPermission]:
    """Return who the user shares one of their base budgets with

    Args:
        db: Active database session
        base_budget_id: Base budget identifier from the route path
        user_id: Authenticated user requesting permissions
        filtered_user_id: Optional user filter for permission rows

    Returns:
        Budget permissions ordered by creation time

    Raises:
        HTTPException: The base budget isn't the user's own
    """
    await get_own_base_budget(db, base_budget_id, user_id, not_own_detail=NOT_OWN_BUDGET_DETAIL)

    permissions_query = select(BudgetPermission).where(BudgetPermission.base_budget_id == base_budget_id)
    if filtered_user_id:
        permissions_query = permissions_query.where(BudgetPermission.user_id == filtered_user_id)
    return list(await db.scalars(permissions_query.order_by(BudgetPermission.created_at)))
