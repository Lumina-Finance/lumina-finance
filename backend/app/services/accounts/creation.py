"""Creating an account with the balance history it starts from"""

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, AccountBalanceSnapshot
from app.models.user import User
from app.schemas.account import CreateAccountRequest
from app.services.accounts.balance_adjustments import add_account_starting_balance_adjustment
from app.utils.dates import ACCOUNT_OWNER_PROFILE, OWN_PROFILE, resolve_timezone


@dataclass(frozen=True)
class AccountCreationScope:
    """Resolved ownership and date-anchor details for a new account

    Attributes:
        owner_id: User identifier for personal account ownership
        group_id: Group identifier for group account ownership
        anchor_tz: Timezone used for initial balance dates
    """

    owner_id: uuid.UUID | None
    group_id: uuid.UUID | None
    anchor_tz: str


async def create_account_with_initial_balance_history(
    db: AsyncSession,
    data: CreateAccountRequest,
    creation_scope: AccountCreationScope,
    user: User,
) -> Account:
    """Create an account with its initial balance history

    Args:
        db: Active database session
        data: Account creation request body
        creation_scope: Resolved ownership and date-anchor details
        user: Authenticated user creating the account

    Returns:
        Created account row pending commit

    Raises:
        HTTPException: Anchor timezone is not a zone the app recognizes
    """
    account = Account(
        owner_id=creation_scope.owner_id,
        group_id=creation_scope.group_id,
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

    # A group account anchors on the owner's day rather than the actor's, so a refusal has to say
    # whose setting it could not read
    anchor_stored_on = OWN_PROFILE if creation_scope.group_id is None else ACCOUNT_OWNER_PROFILE
    anchor_tz = resolve_timezone(creation_scope.anchor_tz, stored_on=anchor_stored_on)
    anchor_dt = account.created_at.astimezone(anchor_tz).date()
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
