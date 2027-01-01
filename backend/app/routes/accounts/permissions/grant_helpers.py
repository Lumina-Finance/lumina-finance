"""Account permission grant helpers"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import AccountPermission
from app.schemas.permission import GrantAccountPermissionRequest
from app.services.accounts.access import get_own_personal_account
from app.services.cache_state import mark_accounts_changed
from app.services.sharing import require_members_to_share

NOT_OWN_ACCOUNT_DETAIL = "Only an account's owner can manage who it is shared with"


async def grant_account_permission_to_member(
    db: AsyncSession,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
    data: GrantAccountPermissionRequest,
) -> AccountPermission:
    """Give a member of one of the owner's groups access to an account, or change the access they have through it

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        user_id: Authenticated user making the change
        data: Requested group, member and permission level

    Returns:
        Created or updated account permission row

    Raises:
        HTTPException: The account isn't the user's own, or the user or the member isn't in the group
    """
    await get_own_personal_account(db, account_id, user_id, not_own_detail=NOT_OWN_ACCOUNT_DETAIL)
    await require_members_to_share(db, data.group_id, user_id, data.user_id)

    # Look for an existing permission so repeated grants update the access level instead of duplicating rows
    permission = await db.scalar(
        select(AccountPermission).where(
            AccountPermission.group_id == data.group_id,
            AccountPermission.user_id == data.user_id,
            AccountPermission.account_id == account_id,
        )
    )
    if permission is None:
        permission = AccountPermission(group_id=data.group_id, user_id=data.user_id, account_id=account_id, owner_id=user_id, level=data.level)
        db.add(permission)
    else:
        permission.level = data.level

    await mark_accounts_changed(db, [account_id])
    await db.commit()
    await db.refresh(permission)
    return permission
