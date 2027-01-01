"""Base budget deletion helpers"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.budgets.access import get_own_base_budget, lock_base_budget
from app.services.cache_state import mark_base_budgets_changed


async def delete_base_budget_for_user(
    db: AsyncSession,
    user_id: uuid.UUID,
    base_budget_id: uuid.UUID,
) -> None:
    """Delete one of the user's own base budgets

    Args:
        db: Active database session
        user_id: Authenticated user identifier
        base_budget_id: Base budget identifier from the route path

    Raises:
        HTTPException: The base budget isn't visible to the user, is visible but someone else's, or was
            deleted by another request meanwhile
    """
    base_budget = await get_own_base_budget(db, base_budget_id, user_id, not_own_detail="Only a budget's owner can delete it")
    await lock_base_budget(db, base_budget_id)
    await mark_base_budgets_changed(db, [base_budget_id])
    await db.delete(base_budget)
    await db.commit()
