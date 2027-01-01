"""Base budget permission grant helpers"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BudgetPermission
from app.schemas.permission import GrantBudgetPermissionRequest
from app.services.budgets.access import get_own_base_budget
from app.services.cache_state import mark_base_budgets_changed
from app.services.sharing import require_members_to_share

NOT_OWN_BUDGET_DETAIL = "Only a budget's owner can manage who it is shared with"


async def grant_base_budget_permission_to_member(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    user_id: uuid.UUID,
    data: GrantBudgetPermissionRequest,
) -> BudgetPermission:
    """Give a member of one of the owner's groups access to a base budget, or change the access they have through it

    Args:
        db: Active database session
        base_budget_id: Base budget identifier from the route path
        user_id: Authenticated user making the change
        data: Requested group, member and permission level

    Returns:
        Created or updated budget permission row

    Raises:
        HTTPException: The base budget isn't the user's own, or the user or the member isn't in the group
    """
    await get_own_base_budget(db, base_budget_id, user_id, not_own_detail=NOT_OWN_BUDGET_DETAIL)
    await require_members_to_share(db, data.group_id, user_id, data.user_id)

    # Look for an existing permission so repeated grants update the access level instead of duplicating rows
    permission = await db.scalar(
        select(BudgetPermission).where(
            BudgetPermission.group_id == data.group_id,
            BudgetPermission.user_id == data.user_id,
            BudgetPermission.base_budget_id == base_budget_id,
        )
    )
    if permission is None:
        permission = BudgetPermission(
            group_id=data.group_id, user_id=data.user_id, base_budget_id=base_budget_id, owner_id=user_id, level=data.level
        )
        db.add(permission)
    else:
        permission.level = data.level

    await mark_base_budgets_changed(db, [base_budget_id])
    await db.commit()
    await db.refresh(permission)
    return permission
