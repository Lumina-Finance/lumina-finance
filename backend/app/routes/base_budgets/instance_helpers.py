"""Base budget instance creation helpers"""

import uuid
from datetime import date, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls.functions import USER_TZ
from app.models.base import PermissionLevel
from app.models.budget import BaseBudget, Budget
from app.models.user import User
from app.permissions import check_base_budget_access
from app.schemas.budget import BudgetResponse, CreateBudgetRequest
from app.services.allowance.currency import require_writable_record
from app.services.budgets.access import lock_base_budget
from app.services.budgets.limits import remove_oldest_periods_for_new_one
from app.services.budgets.periods import compute_period_end, iter_period_starts_through, validate_period_start
from app.services.budgets.response_helpers import get_budget_response
from app.services.cache_state import mark_base_budgets_changed
from app.utils.dates import BUDGET_OWNER_PROFILE, resolve_timezone


def _get_initial_budget_period_starts(base_budget: BaseBudget, period_start: date, today: date) -> list[date]:
    """Return initial period starts for a base budget

    Args:
        base_budget: Base budget row being created
        period_start: First requested period start date
        today: Current date in the user's timezone

    Returns:
        Period start dates to materialize
    """
    if not base_budget.recurs:
        return [period_start]

    return list(
        iter_period_starts_through(
            period_start,
            today,
            base_budget.recurrence_freq,
            base_budget.instance_length,
            dom=base_budget.recurrence_dom,
            month=base_budget.recurrence_month,
        )
    )


def add_initial_budget_instances(
    db: AsyncSession,
    base_budget: BaseBudget,
    period_start: date | None,
    overall_limit: int | None,
    today: date,
) -> None:
    """Add initial budget instances for a newly created base budget

    Args:
        db: Active database session
        base_budget: Base budget row receiving initial instances
        period_start: Optional first requested period start date
        overall_limit: Optional limit applied to each initial instance
        today: Current date in the user's timezone
    """
    _raise_if_base_budget_archived(base_budget)

    if period_start is None or overall_limit is None:
        return

    # Materialize recurring history through the user's local current period
    for initial_period_start in _get_initial_budget_period_starts(base_budget, period_start, today):
        db.add(
            Budget(
                base_budget_id=base_budget.id,
                period_start=initial_period_start,
                period_end=compute_period_end(
                    initial_period_start,
                    base_budget.recurrence_freq,
                    base_budget.instance_length,
                    dom=base_budget.recurrence_dom,
                    month=base_budget.recurrence_month,
                ),
                overall_limit=overall_limit,
            ),
        )


async def create_budget_instance_and_get_response(
    db: AsyncSession,
    user: User,
    base_budget_id: uuid.UUID,
    data: CreateBudgetRequest,
    now: datetime,
) -> BudgetResponse:
    """Create a budget instance under a base budget and return its API response

    A period shows the owner's spending over its dates. So someone with write access adds only the next one
    the owner's schedule makes due, and deletes none to make room for it, leaving that to the owner's next.
    A read-only budget takes no new period, its scheduled next one included

    Args:
        db: Active database session
        user: Authenticated user creating the budget instance
        base_budget_id: Base budget identifier receiving the budget instance
        data: Budget instance creation request body
        now: Current moment, timezone-aware

    Returns:
        Created budget instance response

    Raises:
        HTTPException: The user may not change the budget, its currency keeps it read-only, period start is
            invalid, period overlaps, or the budget is someone else's and its schedule doesn't make the period due
    """
    await check_base_budget_access(db, base_budget_id, user.id, PermissionLevel.WRITE)

    # Locking before any check makes a second copy of the same period wait and then meet the first, so it is
    # refused before it removes anything, and shows what the owner changed meanwhile
    base_budget = await lock_base_budget(db, base_budget_id)
    _raise_if_base_budget_archived(base_budget)
    await require_writable_record(db, user, base_budget)
    _validate_budget_instance_period_start(base_budget, data)
    period_end = compute_period_end(
        data.period_start,
        base_budget.recurrence_freq,
        base_budget.instance_length,
        dom=base_budget.recurrence_dom,
        month=base_budget.recurrence_month,
    )

    await _raise_for_overlapping_budget_instance(db, base_budget_id, data.period_start, period_end)
    if base_budget.owner_id == user.id:
        await remove_oldest_periods_for_new_one(db, base_budget)
    else:
        await _raise_unless_next_period_due(db, base_budget, data.period_start, now)

    budget = Budget(
        base_budget_id=base_budget_id,
        period_start=data.period_start,
        period_end=period_end,
        overall_limit=data.overall_limit,
    )
    db.add(budget)
    await mark_base_budgets_changed(db, [base_budget_id])
    await db.commit()
    await db.refresh(budget)

    response = await get_budget_response(db, user, budget, base_budget)
    return response


def _validate_budget_instance_period_start(base_budget: BaseBudget, data: CreateBudgetRequest) -> None:
    """Raise when a budget instance period start does not match the base budget cadence

    Args:
        base_budget: Parent base budget defining the recurrence cadence
        data: Budget instance creation request body

    Raises:
        HTTPException: Period start does not align with the parent cadence
    """
    alignment_error = validate_period_start(
        data.period_start,
        base_budget.recurrence_freq,
        weekday=base_budget.recurrence_weekday,
        dom=base_budget.recurrence_dom,
        month=base_budget.recurrence_month,
    )
    if alignment_error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=alignment_error,
        )


async def _raise_for_overlapping_budget_instance(
    db: AsyncSession,
    base_budget_id: uuid.UUID,
    period_start: date,
    period_end: date,
) -> None:
    """Raise when the requested budget instance overlaps an existing instance

    Args:
        db: Active database session
        base_budget_id: Base budget identifier receiving the budget instance
        period_start: Requested budget instance period start
        period_end: Computed budget instance period end

    Raises:
        HTTPException: Another budget instance overlaps the requested period
    """
    overlapping_budget_query = select(Budget).where(
        Budget.base_budget_id == base_budget_id,
        Budget.period_start <= period_end,
        Budget.period_end >= period_start,
    )

    # Block overlapping instances because two ranges overlap when each starts before the other ends
    overlap_result = await db.execute(overlapping_budget_query)
    if overlap_result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A budget instance already exists for this period",
        )


async def _raise_unless_next_period_due(db: AsyncSession, base_budget: BaseBudget, period_start: date, now: datetime) -> None:
    """Raise unless a period is the next one in a repeating budget's schedule and has started for its owner

    Args:
        db: Active database session
        base_budget: Parent base budget, locked
        period_start: Requested budget instance period start
        now: Current moment, timezone-aware

    Raises:
        HTTPException: The budget doesn't repeat, or the period isn't the day after its newest one or hasn't
            started, or the owner's stored timezone is not a zone the app recognizes
    """
    owner_tz = await db.scalar(select(literal_column(f"{USER_TZ}(base_budgets.owner_id)")).where(BaseBudget.id == base_budget.id))
    today = now.astimezone(resolve_timezone(owner_tz, stored_on=BUDGET_OWNER_PROFILE)).date()
    newest_end = await db.scalar(select(func.max(Budget.period_end)).where(Budget.base_budget_id == base_budget.id))
    due = base_budget.recurs and newest_end is not None and newest_end + timedelta(days=1) == period_start <= today
    if not due:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a budget's owner can add a period other than the next one in its schedule",
        )


def _raise_if_base_budget_archived(base_budget: BaseBudget) -> None:
    """Raise when a base budget is archived and cannot generate period instances

    Args:
        base_budget: Base budget whose archived state gates instance generation

    Raises:
        HTTPException: Base budget is archived
    """
    if base_budget.is_archived:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot generate budget instances for an archived base budget",
        )


async def resume_budget_generation_at_current_period(
    db: AsyncSession,
    base_budget: BaseBudget,
    today: date,
) -> None:
    """Create the current-period budget instance when a base budget is unarchived

    Args:
        db: Active database session
        base_budget: Base budget being unarchived
        today: Current date in the user's timezone
    """
    _raise_if_base_budget_archived(base_budget)
    await lock_base_budget(db, base_budget.id)

    latest_budget_query = (
        select(Budget).where(Budget.base_budget_id == base_budget.id).order_by(Budget.period_start.desc(), Budget.created_at.desc()).limit(1)
    )

    # The newest instance supplies both the series phase origin and the carry-forward cap
    latest_result = await db.execute(latest_budget_query)
    latest_budget = latest_result.scalar_one_or_none()

    # A base budget with no prior instance has no phase and no series to resume
    if latest_budget is None:
        return

    # Walk contiguous full-length periods forward from the series phase until one contains today
    # so the resumed period stays aligned with the real series rather than a single-unit anchor
    current_period_start = latest_budget.period_start
    current_period_end = latest_budget.period_end
    while current_period_end < today:
        current_period_start = current_period_end + timedelta(days=1)
        current_period_end = compute_period_end(
            current_period_start,
            base_budget.recurrence_freq,
            base_budget.instance_length,
            dom=base_budget.recurrence_dom,
            month=base_budget.recurrence_month,
        )

    overlapping_budget_query = select(Budget).where(
        Budget.base_budget_id == base_budget.id,
        Budget.period_start <= current_period_end,
        Budget.period_end >= current_period_start,
    )

    # Skip creation when an existing instance already covers the current period so resume stays idempotent
    overlap_result = await db.execute(overlapping_budget_query)
    if overlap_result.scalar_one_or_none():
        return

    await remove_oldest_periods_for_new_one(db, base_budget)
    db.add(
        Budget(
            base_budget_id=base_budget.id,
            period_start=current_period_start,
            period_end=current_period_end,
            overall_limit=latest_budget.overall_limit,
        ),
    )
