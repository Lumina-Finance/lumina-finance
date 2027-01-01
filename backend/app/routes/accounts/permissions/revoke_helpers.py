"""Account permission revoke helpers"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import AccountPermission
from app.routes.accounts.permissions.grant_helpers import NOT_OWN_ACCOUNT_DETAIL
from app.services.accounts.access import get_own_personal_account
from app.services.cache_state import mark_accounts_changed


async def revoke_account_permission_for_owner(
    db: AsyncSession,
    account_id: uuid.UUID,
    permission_id: uuid.UUID,
    user_id: uuid.UUID,
) -> None:
    """Take back the access someone has to one of the user's accounts through a group

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        permission_id: Permission identifier from the route path
        user_id: Authenticated user making the change

    Raises:
        HTTPException: The account isn't the user's own, or the permission is missing
    """
    await get_own_personal_account(db, account_id, user_id, not_own_detail=NOT_OWN_ACCOUNT_DETAIL)

    # Fetch the permission row within the account so revocation cannot cross account boundaries
    permission = await db.scalar(
        select(AccountPermission).where(AccountPermission.id == permission_id, AccountPermission.account_id == account_id)
    )
    if permission is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Permission not found")

    # Marked while the permission still names the group, whose members may be losing their last way in
    await mark_accounts_changed(db, [account_id])
    await db.delete(permission)
    await db.commit()
