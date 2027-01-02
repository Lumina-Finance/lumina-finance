"""Account update helpers"""

import uuid
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.base import PermissionLevel
from app.models.user import User
from app.permissions import check_account_access
from app.routes.accounts.request_validation_helpers import validate_update_account_request
from app.routes.accounts.response_loading_helpers import get_account_for_response
from app.routes.accounts.tax_advantaged_category_link_helpers import validate_update_account_tax_advantaged_category_link
from app.schemas.account import UpdateAccountRequest
from app.services.accounts.access import lock_account
from app.services.accounts.balance_adjustments import (
    validate_no_transactions_after_archive_date,
    zero_account_balance_for_archive,
)
from app.services.allowance.currency import require_writable_record
from app.services.bank_sync.manual_entries import refuse_archiving_a_linked_account
from app.services.cache_state import mark_accounts_changed


async def update_account_for_user(
    db: AsyncSession,
    account_id: uuid.UUID,
    data: UpdateAccountRequest,
    user: User,
    response_date: date,
) -> Account:
    """Update an account for a user

    Args:
        db: Active database session
        account_id: Account identifier from the route path
        data: Account fields to update
        user: Authenticated user updating the account
        response_date: Date used for balance fields and archive adjustment rows

    Returns:
        Updated account with derived balance fields

    Raises:
        HTTPException: User lacks write access, changes what only the owner may, or update fields are invalid
    """
    account = await check_account_access(db, account_id, user.id, PermissionLevel.WRITE, lock_against_delete=True)

    updates = data.model_dump(exclude_unset=True)
    if not updates:
        return await get_account_for_response(db, user, account_id, response_date)

    if account.owner_id != user.id:
        # The access rules compare the account's tax-advantaged category with the stored one, so an owner's
        # change saved meanwhile would otherwise read as this person's and fail the edit
        account = await lock_account(db, account_id)

    # Archiving and unarchiving stay open on a read-only account, so it can always be put away. The edit
    # form sends every field with each save, so only a field it changes counts
    changed = {field for field, value in updates.items() if getattr(account, field) != value}
    if changed - {"is_archived"}:
        await require_writable_record(db, user, account)
    await validate_update_account_request(db, account, updates)
    await validate_update_account_tax_advantaged_category_link(db, account, updates, user.id)
    await apply_account_updates(db, account, updates, user, response_date)

    # Mark the account changed before returning it with derived fields
    await mark_accounts_changed(db, [account_id])

    # Build the response before committing, since a delete of the account may take the row the moment
    # this commits
    response_account = await get_account_for_response(
        db,
        user,
        account_id,
        response_date,
        refresh_cached_account=True,
    )
    await db.commit()
    return response_account


async def apply_account_updates(
    db: AsyncSession,
    account: Account,
    updates: Mapping[str, Any],
    user: User,
    archive_date: date,
) -> None:
    """Apply account update fields and archive balance adjustment

    Args:
        db: Active database session
        account: Account being updated
        updates: Explicit fields from the account update request
        user: Authenticated user updating the account
        archive_date: Date used for archive balance adjustment rows
    """
    should_archive = updates.get("is_archived") is True and not account.is_archived
    if should_archive:
        # Archiving writes an adjustment dated today. A linked account's bank supplies it
        await refuse_archiving_a_linked_account(db, account, user)
        await validate_no_transactions_after_archive_date(db, account, archive_date)

    # Apply requested fields before adding any archive balance adjustment
    for field, value in updates.items():
        setattr(account, field, value)

    if should_archive:
        await zero_account_balance_for_archive(db, account, user, archive_date)
