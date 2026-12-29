"""Account value response helpers"""

import uuid
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.user import User
from app.routes.accounts.response_loading_helpers import get_account_for_response
from app.schemas.account import UpdateAccountValueRequest
from app.services.accounts.value_update import update_account_value_for_user
from app.utils.dates import resolve_timezone


async def update_account_value_response(
    db: AsyncSession,
    account_id: uuid.UUID,
    data: UpdateAccountValueRequest,
    user: User,
) -> Account:
    """Update a property or vehicle account's value and return the account with its derived fields

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        data: What the account is worth today
        user: Authenticated user updating the value

    Returns:
        Account with derived balance fields

    Raises:
        HTTPException: The account isn't visible to the user or can't take the value, or a stored
            timezone does not resolve
    """
    today = datetime.now(resolve_timezone(user.tz)).date()
    await update_account_value_for_user(db, account_id, data.value, user, today)
    return await get_account_for_response(db, user, account_id, today)
