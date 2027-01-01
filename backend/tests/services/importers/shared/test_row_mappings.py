"""Errors the shared row-mapping lookups raise without a database

Both read only the arguments handed to them, so building a category in memory and calling the
function directly reaches branches a route test cannot: the schema and staging refuse these shapes
before a request carrying either would reach the route.
"""

import uuid

import pytest
from fastapi import HTTPException

from app.models.category import Category
from app.services.importers.shared.row_mappings import get_import_row_category, validate_import_category_can_be_used

_USER_ID = uuid.uuid4()


def test_a_row_naming_a_category_source_the_payload_never_declared_is_refused():
    """A category source absent from the declared mappings raises rather than matching nothing quietly."""
    with pytest.raises(HTTPException) as exc_info:
        get_import_row_category({}, "Groceries")

    assert exc_info.value.status_code == 422
    assert exc_info.value.detail == "The category source Groceries is not mapped"


@pytest.mark.parametrize(
    ("owner_id", "group_id"),
    [(None, uuid.uuid4()), (_USER_ID, uuid.uuid4()), (uuid.uuid4(), None)],
    ids=["a-groups", "a-groups-made-by-the-user", "someone-elses"],
)
def test_a_category_that_isnt_the_users_own_is_refused(owner_id, group_id):
    """A category belonging to a group can't be used by an import, even one the user made, and nor can another person's."""
    category = Category(group_id=group_id, owner_id=owner_id, is_system=False)

    with pytest.raises(HTTPException) as exc_info:
        validate_import_category_can_be_used(category, _USER_ID)

    assert exc_info.value.status_code == 422
    assert exc_info.value.detail == "Category not found"
