"""Shared transaction access query helpers"""

import uuid

from sqlalchemy import select

from app.models.account import Account
from app.permissions.accounts import visible_account_condition


def accessible_account_ids_subquery(user_id: uuid.UUID):
    """Return a scalar subquery for accounts the user can read

    Args:
        user_id: Identifier for the user requesting transaction access

    Returns:
        A scalar subquery of account IDs readable by the user through ownership
        or a permission the owner gave them
    """
    return select(Account.id).where(visible_account_condition(user_id)).scalar_subquery()
