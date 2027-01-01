"""Account listing helpers"""

import uuid
from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.account import Account
from app.models.user import User
from app.permissions.accounts import attach_account_write_capabilities, visible_account_condition
from app.routes.accounts.balance_field_helpers import attach_account_balance_fields
from app.services.allowance.currency import attach_read_only_reasons


async def get_account_overviews_for_user(
    db: AsyncSession,
    user: User,
    as_of_date: date,
) -> list[Account]:
    """Return account overviews visible to a user

    Args:
        db: Active database session
        user: Authenticated user requesting accounts
        as_of_date: Date used for current balance fields

    Returns:
        Accounts visible to the user with derived balance fields attached
    """
    accounts = await get_accounts_visible_to_user(db, user.id)
    await attach_account_write_capabilities(db, accounts, user.id)
    await attach_read_only_reasons(db, user, accounts)

    # Attach balance fields after access filtering so each account has overview totals
    await attach_account_balance_fields(db, accounts, user, as_of_date)
    return accounts


async def get_accounts_visible_to_user(db: AsyncSession, user_id: uuid.UUID) -> list[Account]:
    """Return accounts visible to a user

    Args:
        db: Active database session
        user_id: Authenticated user identifier

    Returns:
        Accounts the user owns or holds a permission on
    """
    query = select(Account).options(selectinload(Account.institution)).where(visible_account_condition(user_id)).order_by(Account.created_at)
    return list((await db.scalars(query)).all())
