"""Creating an account with the balance history it starts from"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, AccountBalanceSnapshot
from app.models.user import User
from app.schemas.account import CreateAccountRequest
from app.services.accounts.balance_adjustments import add_account_starting_balance_adjustment
from app.utils.dates import resolve_timezone


async def create_account_with_initial_balance_history(
    db: AsyncSession,
    data: CreateAccountRequest,
    user: User,
) -> Account:
    """Create an account with its initial balance history

    Args:
        db: Active database session
        data: Account creation request body
        user: Authenticated user creating the account, who owns it

    Returns:
        Created account row pending commit

    Raises:
        HTTPException: The user's timezone is not a zone the app recognizes
    """
    account = Account(
        owner_id=user.id,
        account_kind=data.account_kind,
        account_type=data.account_type,
        tax_advantaged_category_id=data.tax_advantaged_category_id,
        name=data.name,
        institution_id=data.institution_id,
        currency=data.currency,
        credit_limit=data.credit_limit,
        notes=data.notes,
        is_archived=data.is_archived,
    )
    db.add(account)
    await db.flush()

    anchor_dt = account.created_at.astimezone(resolve_timezone(user.tz)).date()
    db.add(
        AccountBalanceSnapshot(
            account_id=account.id,
            dt=anchor_dt,
            balance=0,
        )
    )

    if data.starting_balance:
        await add_account_starting_balance_adjustment(
            db,
            account,
            user=user,
            amount=data.starting_balance,
            adjustment_date=anchor_dt,
        )

    return account
