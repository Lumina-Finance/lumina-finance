"""Budget deletion route helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import PermissionLevel
from app.models.user import User
from app.permissions import check_budget_access
from app.services.allowance.currency import require_writable_record
from app.services.budgets.deletion import delete_budget_instance


async def delete_budget_for_user(
    db: AsyncSession,
    budget_id: uuid.UUID,
    user: User,
) -> None:
    """Delete a budget instance of one of the user's own budgets

    A period is part of its budget's history, so a read-only budget keeps every period. The budget
    itself can still be deleted or archived

    Args:
        db: Active database session
        budget_id: Budget instance identifier from the route path
        user: Authenticated user deleting the budget instance

    Raises:
        HTTPException: The budget isn't visible to the user, or is visible but someone else's, or its
            currency keeps it read-only
    """
    budget, base_budget = await check_budget_access(db, budget_id, user.id, PermissionLevel.READ)
    if base_budget.owner_id != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only a budget's owner can delete its periods")
    await require_writable_record(db, user, base_budget)
    await delete_budget_instance(db, budget, base_budget)
