"""Tracked category validation shared by budget routes and importers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.category import Category


async def get_valid_tracked_category_ids(
    db: AsyncSession,
    category_ids: list[uuid.UUID],
    user_id: uuid.UUID,
) -> list[uuid.UUID]:
    """Return tracked category identifiers the user may add to a base budget, which are the built-in ones and their own

    Args:
        db: Active database session
        category_ids: Requested tracked category identifiers
        user_id: Authenticated user identifier

    Returns:
        Deduplicated tracked category identifiers

    Raises:
        HTTPException: A category is missing, or is neither built in nor the user's own
    """
    if not category_ids:
        return []

    # Deduplicate before querying so repeated IDs are not treated as missing
    unique_category_ids = list(set(category_ids))
    found_category_ids = await get_allowed_tracked_category_ids(db, unique_category_ids, user_id)

    # Missing and out-of-scope categories use the same client-facing validation error
    if found_category_ids != set(unique_category_ids):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Category not found")
    return unique_category_ids


async def get_allowed_tracked_category_ids(
    db: AsyncSession,
    category_ids: list[uuid.UUID],
    user_id: uuid.UUID,
) -> set[uuid.UUID]:
    """Return which requested category identifiers the user may add to a base budget

    Args:
        db: Active database session
        category_ids: Requested tracked category identifiers
        user_id: Authenticated user identifier

    Returns:
        Allowed category identifiers without rejecting missing or forbidden IDs
    """
    if not category_ids:
        return set()

    own_category = (Category.owner_id == user_id) & (Category.group_id.is_(None))
    query = select(Category.id).where(Category.id.in_(set(category_ids)), Category.is_system.is_(True) | own_category)
    result = await db.execute(query)
    return set(result.scalars().all())
