"""Base budget creation helpers"""

import uuid
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.budget import BaseBudget, BudgetTrackedCategory
from app.models.currency import Currency
from app.models.user import User
from app.routes.base_budgets.instance_helpers import add_initial_budget_instances
from app.routes.base_budgets.response_helpers import get_base_budget_response
from app.schemas.budget import BaseBudgetResponse, CreateBaseBudgetRequest
from app.services.allowance.currency import require_currency
from app.services.allowance.require import require_allowance
from app.services.budgets.limits import (
    SETUP_PAST_PERIOD_LIMIT_MESSAGE,
    ensure_category_count_within_limit,
    ensure_room_for_base_budgets,
    ensure_series_within_period_limit,
)
from app.services.budgets.periods import validate_period_start
from app.services.budgets.tracked_categories import get_valid_tracked_category_ids
from app.services.cache_state import mark_base_budgets_changed
from app.statement_timeout import limit_lock_waits


async def create_base_budget_and_get_response(
    db: AsyncSession,
    user: User,
    data: CreateBaseBudgetRequest,
    today: date,
) -> BaseBudgetResponse:
    """Create a base budget and return its API response

    Args:
        db: Active database session
        user: Authenticated user creating the base budget
        data: Base budget creation request body
        today: Current date in the user's timezone

    Returns:
        Created base budget response

    Raises:
        HTTPException: Currency, categories, or period cadence are invalid, or the person already
            keeps the most budgets or the budget tracks more categories than allowed
    """
    await _validate_base_budget_currency_exists(db, data.currency)
    valid_tracked_category_ids = await get_valid_tracked_category_ids(db, data.category_ids, user.id)
    _validate_initial_period_alignment(data)
    if data.recurs and data.period_start is not None:
        ensure_series_within_period_limit(
            data.period_start,
            today,
            data.recurrence_freq,
            data.instance_length,
            dom=data.recurrence_dom,
            month=data.recurrence_month,
            detail=SETUP_PAST_PERIOD_LIMIT_MESSAGE,
        )
    ensure_category_count_within_limit(len(valid_tracked_category_ids))
    await limit_lock_waits(db)
    await ensure_room_for_base_budgets(db, user.id, 1)
    await require_currency(user.id, user.base_currency, data.currency)
    await require_allowance(db, user.id, AllowanceKind.BUDGET)

    base_budget = BaseBudget(
        owner_id=user.id,
        name=data.name,
        currency=data.currency,
        recurrence_freq=data.recurrence_freq,
        instance_length=data.instance_length,
        recurrence_weekday=data.recurrence_weekday,
        recurrence_dom=data.recurrence_dom,
        recurrence_month=data.recurrence_month,
        recurs=data.recurs,
    )
    db.add(base_budget)
    await db.flush()

    _add_initial_tracked_categories(db, base_budget, valid_tracked_category_ids, data, today)
    add_initial_budget_instances(db, base_budget, data.period_start, data.overall_limit, today)

    await mark_base_budgets_changed(db, [base_budget.id])
    await db.commit()
    await db.refresh(base_budget)

    response = await get_base_budget_response(db, user, base_budget)
    return response


async def _validate_base_budget_currency_exists(db: AsyncSession, currency: str) -> None:
    """Raise when a base budget currency code is missing

    Args:
        db: Active database session
        currency: Currency code requested for the base budget

    Raises:
        HTTPException: Currency code does not exist
    """
    currency_query = select(Currency).where(Currency.id == currency)

    # Confirm the requested currency code exists before creating the base budget
    currency_result = await db.execute(currency_query)
    if not currency_result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid currency code")


def _validate_initial_period_alignment(data: CreateBaseBudgetRequest) -> None:
    """Raise when an initial period start does not match the recurrence cadence

    Args:
        data: Base budget creation request body

    Raises:
        HTTPException: Initial period start is invalid for the recurrence cadence
    """
    if data.period_start is None:
        return

    alignment_error = validate_period_start(
        data.period_start,
        data.recurrence_freq,
        weekday=data.recurrence_weekday,
        dom=data.recurrence_dom,
        month=data.recurrence_month,
    )
    if alignment_error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=alignment_error,
        )


def _add_initial_tracked_categories(
    db: AsyncSession,
    base_budget: BaseBudget,
    category_ids: list[uuid.UUID],
    data: CreateBaseBudgetRequest,
    today: date,
) -> None:
    """Add tracked category links for a new base budget

    Args:
        db: Active database session
        base_budget: Newly created base budget row
        category_ids: Valid tracked category identifiers
        data: Base budget creation request body
        today: Current date in the user's timezone
    """
    category_added_at = data.period_start or today
    for category_id in category_ids:
        tracked_category = BudgetTrackedCategory(
            base_budget_id=base_budget.id,
            category_id=category_id,
            added_at=category_added_at,
        )
        db.add(tracked_category)
