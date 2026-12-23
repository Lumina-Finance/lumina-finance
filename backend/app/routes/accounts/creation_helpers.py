"""Account creation helpers"""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.user import User
from app.routes.accounts.creation_scope_helpers import resolve_account_creation_scope
from app.routes.accounts.request_validation_helpers import validate_create_account_request
from app.routes.accounts.response_loading_helpers import get_account_for_response
from app.routes.accounts.tax_advantaged_category_link_helpers import validate_create_account_tax_advantaged_category_link
from app.schemas.account import CreateAccountRequest
from app.services.accounts.creation import create_account_with_initial_balance_history
from app.services.allowance.currency import require_currency
from app.services.allowance.require import require_allowance
from app.services.cache_state import mark_cache_changed_for_scope
from app.utils.dates import resolve_timezone


async def create_account_for_user(
    db: AsyncSession,
    user: User,
    data: CreateAccountRequest,
) -> Account:
    """Create a personal or group account for a user

    Args:
        db: Active database session
        user: Authenticated user creating the account
        data: Account creation request body

    Returns:
        Created account with derived balance fields

    Raises:
        HTTPException: Account details, ownership, or linked tax-advantaged category are invalid, the allowance check refuses the
            user another account or an account in a currency other than their main one, or the stored timezone does not resolve
    """
    await validate_create_account_request(db, data)
    creation_scope = await resolve_account_creation_scope(db, user, data.group_id)
    await validate_create_account_tax_advantaged_category_link(db, data, creation_scope, user.id)
    await require_currency(user.id, user.base_currency, data.currency, group_id=creation_scope.group_id)
    await require_allowance(db, user.id, AllowanceKind.ACCOUNT, group_id=creation_scope.group_id)

    # Resolved before anything is written, since the response date is read after the commit and a
    # refusal there would leave the account created and the request failed
    viewer_tz = resolve_timezone(user.tz)

    account = await create_account_with_initial_balance_history(db, data, creation_scope, user)

    # Mark the account scope stale before returning the account with derived fields
    await mark_cache_changed_for_scope(db, user_id=account.owner_id, group_id=account.group_id)
    await db.commit()

    response_date = datetime.now(viewer_tz).date()
    response_account = await get_account_for_response(db, user, account.id, response_date)
    return response_account
