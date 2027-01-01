"""Base budget tracked category helpers"""

import uuid
from datetime import date

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BudgetTrackedCategory
from app.services.budgets.limits import ensure_category_count_within_limit
from app.services.budgets.tracked_categories import get_valid_tracked_category_ids


async def update_tracked_category_links(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    category_ids: list[uuid.UUID],
    user_id: uuid.UUID,
    changed_at: date,
) -> None:
    """Update active tracked category links for a base budget

    Args:
        db: Active database session
        base_budget_id: Base budget identifier receiving link changes
        category_ids: Requested tracked category identifiers
        user_id: Authenticated user identifier
        changed_at: Date to store when links are added or removed

    Raises:
        HTTPException: A category being added is missing or not one the user may track, or the change
            leaves more categories than a budget may track
    """
    valid_category_ids = set(category_ids)

    # Fetch currently active tracked categories so changes can be reconciled without deleting history
    current_result = await db.execute(
        select(BudgetTrackedCategory.category_id).where(
            BudgetTrackedCategory.base_budget_id == base_budget_id,
            BudgetTrackedCategory.removed_at.is_(None),
        ),
    )
    active_category_ids = set(current_result.scalars().all())

    # Only what the change adds is checked, so a budget tracking a category the user can't pick, such as a
    # group's, still saves with it
    added_category_ids = await get_valid_tracked_category_ids(db, list(valid_category_ids - active_category_ids), user_id)

    # A budget already past the limit saves while its categories stay as they are, such as on a rename
    if valid_category_ids != active_category_ids:
        ensure_category_count_within_limit(len(valid_category_ids))

    # Preserve historical rows by marking removed links instead of deleting them
    removed_category_ids = active_category_ids - valid_category_ids
    if removed_category_ids:
        await db.execute(
            sa.update(BudgetTrackedCategory)
            .where(
                BudgetTrackedCategory.base_budget_id == base_budget_id,
                BudgetTrackedCategory.category_id.in_(removed_category_ids),
                BudgetTrackedCategory.removed_at.is_(None),
            )
            .values(removed_at=changed_at),
        )

    # Add only genuinely new links so repeated requests stay idempotent
    for category_id in added_category_ids:
        db.add(
            BudgetTrackedCategory(
                base_budget_id=base_budget_id,
                category_id=category_id,
                added_at=changed_at,
            ),
        )
