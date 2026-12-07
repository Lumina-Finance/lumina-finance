"""Reading a credit card's bank balance with the sign its bank uses

The ledger keeps what a card owes as a negative balance. The provider's protocol doesn't say which
sign a bank sends for it, and banks differ, so each link carries whether its bank gives what a card
owes as a positive balance, which the user sets. The balance comparison reads the bank's balance with
the opposite sign when it is set
"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.base import AccountType
from app.models.user import User
from app.schemas.bank_sync import AccountBankStatusResponse
from app.services.bank_sync.account_link import commit_with_account_bank_status, read_account_bank_status
from app.services.bank_sync.links import lock_live_link
from app.services.cache_state import mark_user_status_changed

ONLY_A_CARD_DETAIL = "Only a credit card's bank balance can be read the other way round"


async def set_bank_reports_owed_as_positive(
    db: AsyncSession,
    user: User,
    account_id: uuid.UUID,
    *,
    bank_reports_owed_as_positive: bool,
) -> AccountBankStatusResponse:
    """Set whether the bank gives what the account's credit card owes as a positive balance

    Args:
        db: Active database session
        user: The account's owner
        account_id: The linked account
        bank_reports_owed_as_positive: Whether to read the bank's balance with the opposite sign

    Returns:
        The account's bank link, with its balance read that way

    Raises:
        HTTPException 403: The account is visible but isn't the user's own personal account
        HTTPException 404: The user can't see the account, or it isn't linked
        HTTPException 422: The account isn't a credit card, or the profile's timezone no longer resolves
    """
    account, link = await lock_live_link(db, user, account_id)
    if account.account_type != AccountType.CREDIT_CARD:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=ONLY_A_CARD_DETAIL)
    if link.bank_reports_owed_as_positive != bank_reports_owed_as_positive:
        link.bank_reports_owed_as_positive = bank_reports_owed_as_positive
        await mark_user_status_changed(db, user.id)
        return await commit_with_account_bank_status(db, user, account.id)
    return await read_account_bank_status(db, user, account.id)
