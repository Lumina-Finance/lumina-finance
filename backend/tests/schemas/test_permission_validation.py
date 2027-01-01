"""Sharing an account or a budget gives read or write access and nothing else"""

import uuid

import pytest
from pydantic import ValidationError

from app.schemas.permission import GrantAccountPermissionRequest, GrantBudgetPermissionRequest

_MEMBER = {"group_id": str(uuid.uuid4()), "user_id": str(uuid.uuid4())}


@pytest.mark.parametrize("model", [GrantAccountPermissionRequest, GrantBudgetPermissionRequest], ids=["account", "budget"])
def test_an_owner_gives_read_or_write_access_and_nothing_else(model):
    """Both levels are read, and the admin level access once had is refused"""
    assert [model(**_MEMBER, level=level).level for level in ("read", "write")] == ["read", "write"]

    with pytest.raises(ValidationError, match="Input should be 'read' or 'write'"):
        model(**_MEMBER, level="admin")
