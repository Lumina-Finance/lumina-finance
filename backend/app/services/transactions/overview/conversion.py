"""Transaction overview currency conversion setup"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account


async def get_overview_accounts_by_id(db: AsyncSession, conversion_rows) -> dict[uuid.UUID, Account]:
    """Return accounts required for overview currency conversion

    Aggregate rows keep account IDs instead of account models, so this helper
    batches parent account loading and returns the account currency lookup used
    by every overview converter

    Args:
        db: Active database session
        conversion_rows: Overview query rows that reference account IDs

    Returns:
        Account rows keyed by account ID
    """
    # A daily cash flow row in the base currency carries no account
    account_ids = {row.account_id for row in conversion_rows if row.account_id is not None}

    # Fetch accounts referenced by aggregate rows so conversion uses the account currency
    accounts = (await db.execute(select(Account).where(Account.id.in_(account_ids)))).scalars().all() if account_ids else []
    return {account.id: account for account in accounts}
