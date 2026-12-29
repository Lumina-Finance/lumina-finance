"""Account route handlers"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.routes.accounts.cash_flow_helpers import get_account_cash_flow_for_user
from app.routes.accounts.creation_helpers import create_account_for_user
from app.routes.accounts.deletion_helpers import delete_account_for_user
from app.routes.accounts.listing_helpers import get_account_overviews_for_user
from app.routes.accounts.permissions import router as permissions_router
from app.routes.accounts.response_loading_helpers import get_account_response_for_user
from app.routes.accounts.snapshots import router as snapshots_router
from app.routes.accounts.spending_breakdown_helpers import get_account_spending_breakdown_for_user
from app.routes.accounts.starting_balance_helpers import record_starting_balance_response
from app.routes.accounts.update_helpers import update_account_for_user
from app.routes.accounts.value_helpers import update_account_value_response
from app.schemas.account import (
    AccountResponse,
    AccountsOverview,
    AccountSpendingBreakdown,
    CreateAccountRequest,
    RecordStartingBalanceRequest,
    UpdateAccountRequest,
    UpdateAccountValueRequest,
)
from app.schemas.dashboard import MonthlyIncomeExpense, RangeKind
from app.utils.dates import resolve_timezone

router = APIRouter(prefix="/accounts", tags=["accounts"])
router.include_router(permissions_router)
router.include_router(snapshots_router)


@router.get("", response_model=list[AccountsOverview])
async def list_accounts(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Return accounts accessible through ownership, group admin, or permission

    Args:
        user: Authenticated user requesting accounts
        db: Active database session

    Returns:
        Accounts the user can access

    Raises:
        HTTPException: The stored timezone does not resolve
    """
    response_date = datetime.now(resolve_timezone(user.tz)).date()
    accounts = await get_account_overviews_for_user(db, user, response_date)
    return accounts


@router.get("/{account_id}", response_model=AccountResponse)
async def get_account(
    account_id: uuid.UUID,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Return a single account by ID

    Args:
        account_id: Account identifier from the route path
        user: Authenticated user requesting the account
        db: Active database session

    Returns:
        Account with derived balance fields

    Raises:
        HTTPException: User does not have read access, or the stored timezone does not resolve
    """
    response_date = datetime.now(resolve_timezone(user.tz)).date()
    account = await get_account_response_for_user(db, account_id, user, response_date)
    return account


@router.get("/{account_id}/spending-breakdown", response_model=AccountSpendingBreakdown)
async def get_account_spending_breakdown_route(
    account_id: uuid.UUID,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    range_: Annotated[RangeKind, Query(alias="range")] = "MTD",
):
    """Return top spending categories and merchants for an account range

    Backs the spending-by-category and top-merchants cards on the account
    detail page. ``range`` picks the calendar period, and the backend derives
    the start date so the frontend only sends the range key

    Args:
        account_id: Account identifier from the route path
        user: Authenticated user requesting the breakdown
        db: Active database session
        range_: Calendar period used for spending totals

    Returns:
        Spending breakdown for the account and range

    Raises:
        HTTPException: User does not have read access, or the stored timezone does not resolve
    """
    as_of_dt = datetime.now(resolve_timezone(user.tz))
    breakdown = await get_account_spending_breakdown_for_user(db, account_id, user.id, range_, as_of_dt)
    return breakdown


@router.get("/{account_id}/cash-flow", response_model=list[MonthlyIncomeExpense])
async def get_account_cash_flow_route(
    account_id: uuid.UUID,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    months: Annotated[int, Query(ge=1, le=24)] = 6,
):
    """Return monthly income and expense totals for an account

    Backs the monthly cash flow widget on the account detail page. Series
    covers ``months`` calendar months ending with the current (in-progress)
    month. Income, expense, and transfer movement are included except Balance
    Adjustment reconciliation rows

    Args:
        account_id: Account identifier from the route path
        user: Authenticated user requesting cash flow
        db: Active database session
        months: Number of months to include, ending in the current month

    Returns:
        Oldest-first monthly income and expense totals

    Raises:
        HTTPException: User does not have read access, or the stored timezone does not resolve
    """
    as_of_dt = datetime.now(resolve_timezone(user.tz))
    cash_flow = await get_account_cash_flow_for_user(db, account_id, user.id, months, as_of_dt)
    return cash_flow


@router.post("", response_model=AccountResponse, status_code=status.HTTP_201_CREATED)
async def create_account(
    data: CreateAccountRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Create a new personal or group-scoped account

    Args:
        data: Account details
        user: Authenticated user creating the account
        db: Active database session

    Returns:
        Created account with derived balance fields

    Raises:
        HTTPException: Account details, ownership, or linked tax-advantaged category are invalid, or the stored timezone does not resolve
    """
    account = await create_account_for_user(db, user, data)
    return account


@router.post("/{account_id}/starting-balance", response_model=AccountResponse)
async def record_starting_balance(
    account_id: uuid.UUID,
    data: RecordStartingBalanceRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Record the starting balance of an account that has no transactions yet

    Args:
        account_id: Account identifier from the route path
        data: Starting balance as the user states it
        user: Authenticated user recording the starting balance
        db: Active database session

    Returns:
        Account with derived balance fields

    Raises:
        HTTPException: The account isn't visible to the user, isn't their own personal account or a
            group account they administer, or already has transactions, or a stored timezone does
            not resolve
    """
    return await record_starting_balance_response(db, account_id, data, user)


@router.post("/{account_id}/value", response_model=AccountResponse)
async def update_account_value(
    account_id: uuid.UUID,
    data: UpdateAccountValueRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Set what a property or vehicle account is worth today

    Args:
        account_id: Account identifier from the route path
        data: What the account is worth today
        user: Authenticated user updating the value
        db: Active database session

    Returns:
        Account with derived balance fields

    Raises:
        HTTPException: The account isn't visible to the user, isn't their own personal account, isn't a
            property or vehicle, or is archived or read-only, or the stored timezone does not resolve
    """
    return await update_account_value_response(db, account_id, data, user)


@router.patch("/{account_id}", response_model=AccountResponse)
async def update_account(
    account_id: uuid.UUID,
    data: UpdateAccountRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Update an account

    Args:
        account_id: Account identifier from the route path
        data: Account fields to update
        user: Authenticated user updating the account
        db: Active database session

    Returns:
        Updated account with derived balance fields

    Raises:
        HTTPException: User lacks admin access or update fields are invalid, or the stored timezone does not resolve
    """
    response_date = datetime.now(resolve_timezone(user.tz)).date()
    account = await update_account_for_user(db, account_id, data, user, response_date)
    return account


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    account_id: uuid.UUID,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Delete an account

    Args:
        account_id: Account identifier from the route path
        user: Authenticated user deleting the account
        db: Active database session

    Raises:
        HTTPException: User does not have admin access
    """
    await delete_account_for_user(db, account_id, user.id)
