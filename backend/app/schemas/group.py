"""Group schemas"""

import uuid
from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, Field
from pydantic_core import PydanticCustomError

from app.schemas.limits import MAX_PROFILE_PICTURE_LENGTH
from app.schemas.request_model import RequestModel


def _refuse_group_id(group_id: uuid.UUID | None) -> uuid.UUID | None:
    """Refuse a request that names a group, since no group is served until groups are built

    The field stays on the request so that naming a group is refused in a sentence that says why, and
    so that an app sending the field as null keeps working
    """
    if group_id is not None:
        raise PydanticCustomError("groups_unavailable", "Shared groups aren't available yet. Please leave group_id out")
    return group_id


# A request's group_id while no group is served: null or absent keeps the record personal
UnavailableGroupId = Annotated[uuid.UUID | None, AfterValidator(_refuse_group_id)]


class GroupResponse(BaseModel):
    """Group returned by list and detail endpoints."""

    id: uuid.UUID
    owner_id: uuid.UUID
    name: str | None
    profile_pic: str | None
    is_archived: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class CreateGroupRequest(RequestModel):
    """Create a new group. The creator becomes the owner and is auto-added as admin."""

    name: str = Field(min_length=1, max_length=128)
    profile_pic: str | None = Field(None, max_length=MAX_PROFILE_PICTURE_LENGTH)


class UpdateGroupRequest(RequestModel):
    """Partial update for a group. Only provided fields are changed."""

    name: str | None = Field(None, min_length=1, max_length=128)
    profile_pic: str | None = Field(None, max_length=MAX_PROFILE_PICTURE_LENGTH)
    is_archived: bool | None = None


class GroupMemberResponse(BaseModel):
    """A single member entry in a group."""

    group_id: uuid.UUID
    user_id: uuid.UUID
    is_admin: bool

    model_config = {"from_attributes": True}


class AddGroupMemberRequest(RequestModel):
    """Add a user to a group. New members join as non-admin."""

    user_id: uuid.UUID


class UpdateGroupMemberAdminRequest(RequestModel):
    """Promote or demote a group member. Only the owner can change admin status."""

    is_admin: bool
