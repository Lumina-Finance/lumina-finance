"""Account permission listing helpers"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import AccountPermission
from app.routes.accounts.permissions.grant_helpers import NOT_OWN_ACCOUNT_DETAIL
from app.services.accounts.access import get_own_personal_account


async def get_account_permissions_for_owner(
    db: AsyncSession,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
    filtered_user_id: uuid.UUID | None = None,
) -> list[AccountPermission]:
    """Return who the user shares one of their accounts with

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        user_id: Authenticated user requesting permissions
        filtered_user_id: Optional user filter for permission rows

    Returns:
        Account permission rows ordered by creation time

    Raises:
        HTTPException: The account isn't the user's own
    """
    await get_own_personal_account(db, account_id, user_id, not_own_detail=NOT_OWN_ACCOUNT_DETAIL)

    permissions_query = select(AccountPermission).where(AccountPermission.account_id == account_id)
    if filtered_user_id:
        permissions_query = permissions_query.where(AccountPermission.user_id == filtered_user_id)
    return list(await db.scalars(permissions_query.order_by(AccountPermission.created_at)))
