"""Account permission checks"""

import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from app.models.account import Account, AccountPermission
from app.models.base import PermissionLevel
from app.permissions.levels import is_permission_level_at_least, require_granted_level


@dataclass
class AccountAccessLookup:
    """Request-local account facts bound to one authenticated user's identity

    Missing entries are authoritative for the loaded request, not invitations to query again
    """

    user_id: uuid.UUID
    accounts: dict[uuid.UUID, Account]

    # Every level the user holds on each account, since one can be shared with them through several groups
    granted_levels: dict[uuid.UUID, list[PermissionLevel]]


def visible_account_condition(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Return the condition an account meets when the user owns it or its owner gave them access to it"""
    shared_account_ids = select(AccountPermission.account_id).where(AccountPermission.user_id == user_id)
    return (Account.owner_id == user_id) | Account.id.in_(shared_account_ids)


async def load_account_access_lookup(
    db: AsyncSession,
    account_ids: set[uuid.UUID],
    user_id: uuid.UUID,
) -> AccountAccessLookup:
    """Load account and caller access facts in sets without deciding authorization

    Args:
        db: Active request database session under its normal row-level security
        account_ids: Unique account references to evaluate in this request
        user_id: Authenticated caller whose permissions are loaded

    Returns:
        Request-local facts for the existing permission evaluator
    """
    lookup = AccountAccessLookup(user_id, {}, {})
    if not account_ids:
        return lookup

    # Include institutions in the account read so response data adds no per-account query
    accounts = (
        (
            await db.execute(
                select(Account).where(Account.id.in_(account_ids)).options(joinedload(Account.institution)),
            )
        )
        .scalars()
        .all()
    )
    lookup.accounts = {account.id: account for account in accounts}
    lookup.granted_levels = await _load_granted_levels(db, [account for account in accounts if account.owner_id != user_id], user_id)
    return lookup


async def _load_granted_levels(
    db: AsyncSession,
    shared_accounts: list[Account],
    user_id: uuid.UUID,
) -> dict[uuid.UUID, list[PermissionLevel]]:
    """Return every level the user holds on accounts that aren't theirs, by account

    Args:
        db: Active database session
        shared_accounts: Accounts other people own, so a list of only the user's own asks nothing
        user_id: User whose permissions are read
    """
    granted_levels: dict[uuid.UUID, list[PermissionLevel]] = {}
    if not shared_accounts:
        return granted_levels

    permissions = await db.execute(
        select(AccountPermission.account_id, AccountPermission.level).where(
            AccountPermission.account_id.in_([account.id for account in shared_accounts]),
            AccountPermission.user_id == user_id,
        )
    )
    for account_id, level in permissions:
        granted_levels.setdefault(account_id, []).append(level)
    return granted_levels


async def attach_account_write_capabilities(
    db: AsyncSession,
    accounts: list[Account],
    user_id: uuid.UUID,
) -> None:
    """Attach the caller's effective write capability to account response rows

    Args:
        db: Active database session
        accounts: Account rows being prepared for a response
        user_id: User receiving the response
    """
    # Read every level in one query so account lists do not add one query per row
    granted_levels = await _load_granted_levels(db, [account for account in accounts if account.owner_id != user_id], user_id)
    for account in accounts:
        account.can_write = account.owner_id == user_id or any(
            is_permission_level_at_least(level, PermissionLevel.WRITE) for level in granted_levels.get(account.id, [])
        )


async def check_account_access(
    db: AsyncSession,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
    required_level: PermissionLevel,
    *,
    access_lookup: AccountAccessLookup | None = None,
    lock_against_delete: bool = False,
) -> Account:
    """Return an account when the user has the required access level

    The account's owner passes at every level. Anyone else needs a permission the owner gave them

    Args:
        db: Active database session
        account_id: Account identifier to check
        user_id: User requesting access
        required_level: Minimum permission level required by the operation
        access_lookup: Optional request-local facts bound to this caller, with no missing-entry fallback
        lock_against_delete: Hold the account until commit so a delete waits for this write, or
            report the account missing when a delete reached it first. Not used with access_lookup

    Returns:
        Account row with institution data loaded

    Raises:
        HTTPException: Account is missing, inaccessible, or below the required permission level
        ValueError: Preloaded facts belong to another user
    """
    if access_lookup is not None and access_lookup.user_id != user_id:
        raise ValueError("Account access lookup belongs to another user")
    if access_lookup is None:
        account = await _get_account_or_404(db, account_id, lock_against_delete=lock_against_delete)
    else:
        account = access_lookup.accounts.get(account_id)
        if account is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")

    if account.owner_id != user_id:
        granted_levels = await _load_granted_levels(db, [account], user_id) if access_lookup is None else access_lookup.granted_levels
        require_granted_level(granted_levels.get(account_id, []), required_level, not_found_detail="Account not found")
    return account


async def _get_account_or_404(
    db: AsyncSession,
    account_id: uuid.UUID,
    *,
    lock_against_delete: bool = False,
) -> Account:
    """Return an account with response data loaded or raise not found

    Args:
        db: Active database session
        account_id: Account identifier to fetch
        lock_against_delete: Take the key-share lock a delete waits on, held through the commit

    Returns:
        Account row with institution data loaded

    Raises:
        HTTPException: Account does not exist
    """
    account_query = select(Account).where(Account.id == account_id).options(selectinload(Account.institution))
    if lock_against_delete:
        # The same lock a foreign key to the account takes, so it blocks only a delete. A delete that
        # commits while this waits leaves no row, which reads as not found
        account_query = account_query.with_for_update(read=True, key_share=True).execution_options(
            populate_existing=True,
        )

    # Fetch the account with institution data so response builders can serialize it in async contexts
    result = await db.execute(account_query)
    account = result.scalar_one_or_none()
    if not account:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")
    return account
