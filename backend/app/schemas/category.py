"""Category schemas"""

import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator
from pydantic.json_schema import SkipJsonSchema

from app.schemas.group import UnavailableGroupId
from app.schemas.limits import MAX_ENUM_TEXT_LENGTH
from app.schemas.names import TrimmedName
from app.schemas.request_model import RequestModel

# Matches the width of an account's name. The unique indexes on the lower-cased name cannot hold a
# name of a few thousand incompressible characters, so a longer one would fail as a server error
MAX_CATEGORY_NAME_LENGTH = 256

# Room for any emoji with skin tone and joiner sequences. One runs to a dozen code points
MAX_CATEGORY_ICON_LENGTH = 32


class CategoryResponse(BaseModel):
    """Category returned by list and detail endpoints."""

    id: uuid.UUID
    group_id: uuid.UUID | None
    owner_id: uuid.UUID | None
    name: str
    kind: str
    icon: str | None
    is_system: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class CreateCategoryRequest(RequestModel):
    """Create a new personal category. A group is refused until groups are served."""

    name: TrimmedName = Field(min_length=1, max_length=MAX_CATEGORY_NAME_LENGTH)
    kind: str = Field(max_length=MAX_ENUM_TEXT_LENGTH)  # CategoryKind enum value
    icon: str | None = Field(None, max_length=MAX_CATEGORY_ICON_LENGTH)
    group_id: UnavailableGroupId = None


class UpdateCategoryRequest(RequestModel):
    """Partial update for a category. Only provided fields are changed."""

    # None represents omission internally, while explicit null is rejected
    name: TrimmedName | SkipJsonSchema[None] = Field(None, min_length=1, max_length=MAX_CATEGORY_NAME_LENGTH)
    icon: str | None = Field(None, max_length=MAX_CATEGORY_ICON_LENGTH)

    @field_validator("name", mode="before")
    @classmethod
    def reject_explicit_null_name(cls, value: object) -> object:
        """Reject a supplied null name while leaving omitted names unchanged

        Args:
            value: Name as supplied in the request body

        Returns:
            The value for normal name validation

        Raises:
            ValueError: The supplied name is null
        """
        if value is None:
            raise ValueError("must not be null")
        return value


class MergeCategoryRequest(RequestModel):
    """Move category references to another category, then delete the source."""

    replacement_category_id: uuid.UUID
