"""Checks shared by every kind of record an owner can share through a group"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.group import GroupMember


async def require_members_to_share(db: AsyncSession, group_id: uuid.UUID, owner_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Refuse an owner sharing a record with someone unless both of them belong to the group they share it through

    Args:
        db: Active database session
        group_id: Group the owner shares the record through
        owner_id: Owner of the record
        user_id: Person the owner gives access to

    Raises:
        HTTPException: The owner named themself, the owner isn't in the group, or the other person isn't
    """
    if user_id == owner_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="An owner already has full access")

    members_query = select(GroupMember.user_id).where(GroupMember.group_id == group_id, GroupMember.user_id.in_([owner_id, user_id]))
    member_ids = set(await db.scalars(members_query))
    if owner_id not in member_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")
    if user_id not in member_ids:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="User is not a member of this group")
