"""Base budget update helpers"""

import uuid
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import PermissionLevel
from app.models.user import User
from app.permissions import check_base_budget_access
from app.routes.base_budgets.category_helpers import update_tracked_category_links
from app.routes.base_budgets.instance_helpers import resume_budget_generation_at_current_period
from app.routes.base_budgets.response_helpers import get_base_budget_response
from app.schemas.budget import BaseBudgetResponse, UpdateBaseBudgetRequest
from app.services.allowance.currency import find_read_only_reason, require_writable_record
from app.services.budgets.access import lock_base_budget
from app.services.budgets.limits import ensure_one_off_budget_can_repeat
from app.services.cache_state import mark_base_budgets_changed


async def update_base_budget_and_get_response(
    db: AsyncSession,
    user: User,
    base_budget_id: uuid.UUID,
    data: UpdateBaseBudgetRequest,
    today: date,
) -> BaseBudgetResponse:
    """Update a base budget and return its API response

    A budget shows spending from accounts only its owner may be able to open. Its categories, whether it
    repeats and whether it is archived decide how much of that other people see, so someone it is shared
    with changes only its name here

    Args:
        db: Active database session
        user: Authenticated user updating the base budget
        base_budget_id: Base budget identifier from the route path
        data: Base budget fields to update
        today: Current date in the user's timezone

    Returns:
        Updated base budget response

    Raises:
        HTTPException: User lacks write access, changes what only the owner may, or update fields are invalid
    """
    base_budget = await check_base_budget_access(db, base_budget_id, user.id, PermissionLevel.WRITE)
    changed_fields = data.model_dump(exclude_unset=True)
    if not changed_fields:
        response = await get_base_budget_response(db, user, base_budget)
        return response

    if base_budget.owner_id != user.id:
        if set(changed_fields) - {"name"}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a budget's owner can change its categories, whether it repeats or whether it's archived",
            )

        # The access rules compare the row with its stored copy, so an owner's change saved meanwhile would
        # otherwise read as this person's and fail the rename
        base_budget = await lock_base_budget(db, base_budget_id)

    # Evaluate the stored archived state before applying the patch so an unarchive request is not self-permitting
    fields_other_than_archived_flag = set(changed_fields) - {"is_archived"}

    # While archived a base budget only accepts clearing its archived flag so historical periods stay frozen
    if base_budget.is_archived and fields_other_than_archived_flag:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot edit an archived base budget",
        )

    # Archiving and unarchiving stay open on a read-only budget, so it can always be put away
    if fields_other_than_archived_flag:
        await require_writable_record(db, user, base_budget)

    # Handle tracked categories separately from simple field updates
    new_category_ids = changed_fields.pop("category_ids", None)

    # Capture the unarchive transition before applying fields so resumption can key off the prior state
    is_unarchiving = changed_fields.get("is_archived") is False and base_budget.is_archived

    if changed_fields.get("recurs") is True and not base_budget.recurs:
        await ensure_one_off_budget_can_repeat(db, base_budget, today)

    for field, value in changed_fields.items():
        setattr(base_budget, field, value)

    if new_category_ids is not None:
        await update_tracked_category_links(
            db,
            base_budget_id,
            new_category_ids,
            user.id,
            today,
        )

    # Resume generation only after the archived flag is cleared so the guard permits the current period.
    # A read-only budget takes no new period, so unarchiving one only brings it back
    if is_unarchiving and await find_read_only_reason(db, user, base_budget) is None:
        await resume_budget_generation_at_current_period(db, base_budget, today)

    await mark_base_budgets_changed(db, [base_budget_id])
    await db.commit()
    await db.refresh(base_budget)

    response = await get_base_budget_response(db, user, base_budget)
    return response
