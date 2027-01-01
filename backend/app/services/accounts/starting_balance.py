"""Account starting balance service"""

import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.schemas.account import RecordStartingBalanceRequest
from app.services.accounts.access import get_own_personal_account
from app.services.accounts.balance_adjustments import record_account_starting_balance
from app.services.allowance.currency import require_writable_record
from app.services.cache_state import mark_accounts_changed

_NOT_OWN_ACCOUNT_DETAIL = "Starting balances can only be recorded on your own accounts"


async def record_starting_balance_for_user(
    db: AsyncSession,
    account_id: uuid.UUID,
    data: RecordStartingBalanceRequest,
    user: User,
    today: date,
) -> None:
    """Record a starting balance on one of the user's own accounts

    A zero amount records nothing. The caller loads the account for its response afterwards

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        data: Starting balance as the user states it
        user: Authenticated user recording the starting balance
        today: The user's today, the date of the starting balance

    Raises:
        HTTPException: The account isn't visible to the user, isn't their own, or can't take a starting balance
    """
    account = await get_own_personal_account(db, account_id, user.id, not_own_detail=_NOT_OWN_ACCOUNT_DETAIL)
    if not data.amount:
        return
    await require_writable_record(db, user, account)

    await record_account_starting_balance(db, account, user=user, amount=data.amount, adjustment_date=today)

    # Mark the account changed before the caller returns it with derived fields
    await mark_accounts_changed(db, [account_id])
    await db.commit()
