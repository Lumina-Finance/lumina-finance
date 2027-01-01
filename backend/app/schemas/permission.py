"""Permission schemas"""

import uuid
from datetime import datetime

from pydantic import BaseModel

from app.models.base import PermissionLevel
from app.schemas.request_model import RequestModel


class GrantAccountPermissionRequest(RequestModel):
    """Give a member of a group access to one of the caller's accounts, or change the access they have."""

    group_id: uuid.UUID
    user_id: uuid.UUID
    level: PermissionLevel


class AccountPermissionResponse(BaseModel):
    """Account permission returned by list and detail endpoints."""

    id: uuid.UUID
    group_id: uuid.UUID
    user_id: uuid.UUID
    account_id: uuid.UUID
    level: PermissionLevel
    created_at: datetime

    model_config = {"from_attributes": True}


class GrantBudgetPermissionRequest(RequestModel):
    """Give a member of a group access to one of the caller's budgets, or change the access they have."""

    group_id: uuid.UUID
    user_id: uuid.UUID
    level: PermissionLevel


class BudgetPermissionResponse(BaseModel):
    """Budget permission returned by list and detail endpoints."""

    id: uuid.UUID
    group_id: uuid.UUID
    user_id: uuid.UUID
    base_budget_id: uuid.UUID
    level: PermissionLevel
    created_at: datetime

    model_config = {"from_attributes": True}
