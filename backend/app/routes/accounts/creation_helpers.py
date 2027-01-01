"""Account creation helpers"""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.user import User
from app.routes.accounts.request_validation_helpers import validate_create_account_request
from app.routes.accounts.response_loading_helpers import get_account_for_response
from app.routes.accounts.tax_advantaged_category_link_helpers import validate_create_account_tax_advantaged_category_link
from app.schemas.account import CreateAccountRequest
from app.services.accounts.creation import create_account_with_initial_balance_history
from app.services.allowance.currency import require_currency
from app.services.allowance.require import require_allowance
from app.services.cache_state import mark_accounts_changed
from app.utils.dates import resolve_timezone


async def create_account_for_user(
    db: AsyncSession,
    user: User,
    data: CreateAccountRequest,
) -> Account:
    """Create an account the user owns

    Args:
        db: Active database session
        user: Authenticated user creating the account
        data: Account creation request body

    Returns:
        Created account with derived balance fields

    Raises:
        HTTPException: Account details or linked tax-advantaged category are invalid, the allowance check refuses the
            user another account or an account in a currency other than their main one, or the stored timezone does not resolve
    """
    await validate_create_account_request(db, data)
    await validate_create_account_tax_advantaged_category_link(db, data, user.id)
    await require_currency(user.id, user.base_currency, data.currency)
    await require_allowance(db, user.id, AllowanceKind.ACCOUNT)

    # Resolved before anything is written, since the response date is read after the commit and a
    # refusal there would leave the account created and the request failed
    viewer_tz = resolve_timezone(user.tz)

    account = await create_account_with_initial_balance_history(db, data, user)

    # Mark the account changed before returning it with derived fields
    await mark_accounts_changed(db, [account.id])
    await db.commit()

    response_date = datetime.now(viewer_tz).date()
    response_account = await get_account_for_response(db, user, account.id, response_date)
    return response_account
