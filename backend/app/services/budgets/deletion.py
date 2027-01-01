"""Budget deletion services"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.budget import BaseBudget, Budget
from app.services.budgets.access import lock_base_budget
from app.services.cache_state import mark_base_budgets_changed


async def delete_budget_instance(db: AsyncSession, budget: Budget, base_budget: BaseBudget) -> None:
    """Delete a budget instance

    Args:
        db: Active database session
        budget: Budget instance row to delete
        base_budget: Parent base budget row used for cache scope

    Raises:
        HTTPException: The base budget was deleted since its access was checked
    """
    await lock_base_budget(db, base_budget.id)
    await mark_base_budgets_changed(db, [base_budget.id])
    await db.delete(budget)
    await db.commit()
