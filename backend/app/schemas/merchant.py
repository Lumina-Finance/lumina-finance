"""Merchant schemas"""

import uuid
from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, Field, field_validator
from pydantic.json_schema import SkipJsonSchema

from app.schemas.group import UnavailableGroupId
from app.schemas.import_run import MAX_IMPORT_MAPPINGS
from app.schemas.names import TrimmedName
from app.schemas.request_model import RequestModel

# One merchant name asked about, bounded by the column merchants are stored in. A lookup asks about at
# most what one import may declare mappings for, since the import page is what asks it
MerchantNameMatchName = Annotated[TrimmedName, Field(min_length=1, max_length=256)]


class MerchantResponse(BaseModel):
    """Merchant returned by list and detail endpoints."""

    id: uuid.UUID
    owner_id: uuid.UUID | None  # Null on a system merchant, which belongs to everyone
    group_id: uuid.UUID | None
    name: str

    # System merchants ship with the app: they cannot be renamed, deleted, or given a default category
    is_system: bool
    default_category_id: uuid.UUID | None
    created_at: datetime

    model_config = {"from_attributes": True}


class CreateMerchantRequest(RequestModel):
    """Create a new personal merchant. A group is refused until groups are served."""

    name: TrimmedName = Field(min_length=1, max_length=256)
    default_category_id: uuid.UUID | None = None
    group_id: UnavailableGroupId = None


class UpdateMerchantRequest(RequestModel):
    """Partial update for a merchant. Only provided fields are changed."""

    # None represents omission internally, while explicit null is rejected
    name: TrimmedName | SkipJsonSchema[None] = Field(None, min_length=1, max_length=256)
    default_category_id: uuid.UUID | None = None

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


class MergeMerchantRequest(RequestModel):
    """Move merchant references to another merchant, then delete the source."""

    replacement_merchant_id: uuid.UUID


class MerchantNameMatchRequest(RequestModel):
    """Merchant names from a file, asked about together.

    The import page asks this rather than holding every merchant a user has, since a person can
    build up thousands of them while the list endpoint answers a page at a time.
    """

    names: list[MerchantNameMatchName] = Field(min_length=1, max_length=MAX_IMPORT_MAPPINGS)


class MerchantNameMatch(BaseModel):
    """One merchant name and the merchant an import would file its rows under."""

    # The value exactly as it was asked about, so the caller can read the answer back against what
    # it sent rather than applying the matching rule a second time
    source: str
    merchant: MerchantResponse
