"""Base budget listing helpers"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BaseBudget
from app.models.user import User
from app.permissions.budgets import visible_base_budget_condition
from app.schemas.budget import BaseBudgetResponse
from app.services.allowance.currency import attach_read_only_reasons
from app.services.budgets.response_helpers import build_base_budget_response, load_tracked_categories


async def get_visible_base_budget_responses(db: AsyncSession, user: User) -> list[BaseBudgetResponse]:
    """Return base budget responses visible to a user

    Args:
        db: Active database session
        user: Authenticated user requesting base budgets

    Returns:
        Responses for the base budgets the user owns or holds a permission on
    """
    base_budgets = (await db.scalars(select(BaseBudget).where(visible_base_budget_condition(user.id)).order_by(BaseBudget.name))).all()

    tracked_categories_by_base_budget = await load_tracked_categories(db, [base_budget.id for base_budget in base_budgets])
    await attach_read_only_reasons(db, user, base_budgets)
    return [build_base_budget_response(base_budget, tracked_categories_by_base_budget.get(base_budget.id, [])) for base_budget in base_budgets]
