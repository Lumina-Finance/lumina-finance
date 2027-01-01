"""Group deletion helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, TaxAdvantagedCategory
from app.models.group import GroupMember
from app.routes.groups.membership_helpers import get_group_membership_or_404, get_group_or_404
from app.services.cache_state import mark_group_member_cache_changed

_STILL_USED_DETAIL = "An account or budget still uses this group's categories, merchants, tags or tax-advantaged categories"


async def delete_group_for_owner(
    db: AsyncSession,
    group_id: uuid.UUID,
    user_id: uuid.UUID,
) -> None:
    """Delete a group after checking owner access, which ends everything shared through it

    Args:
        db: Active database session
        group_id: Group identifier from the route path
        user_id: Authenticated user identifier

    Raises:
        HTTPException: User is not a group member or group owner, or an account or budget still uses something that belongs to the group
    """
    await get_group_membership_or_404(db, group_id, user_id)
    group = await get_group_or_404(db, group_id)

    if group.owner_id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the owner can delete this group")

    # The database would drop an account's link to a tax-advantaged category of the group, so that's refused here
    linked_account = (
        select(Account.id)
        .join(TaxAdvantagedCategory, TaxAdvantagedCategory.id == Account.tax_advantaged_category_id)
        .where(TaxAdvantagedCategory.group_id == group_id)
        .limit(1)
    )
    if await db.scalar(linked_account) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_STILL_USED_DETAIL)

    # Every member is marked while they still belong to the group, since marking someone else is allowed only
    # for a member of a group the caller administers, and in ID order so two writes at once don't deadlock
    member_ids = await db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == group_id).order_by(GroupMember.user_id))
    for member_id in member_ids.all():
        await mark_group_member_cache_changed(db, member_id, group_id)

    await db.delete(group)

    # The group's categories, merchants and tags go with it, and the database refuses that while a transaction or budget uses one
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_STILL_USED_DETAIL) from e
