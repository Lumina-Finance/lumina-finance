"""Seeding many base budgets without going through the API"""

import uuid

from app.models.base import RecurrenceFreq
from app.models.budget import BaseBudget
from tests.conftest import TestSession


async def seed_base_budgets(owner_id, count, *, is_archived=False):
    """Insert base budgets for a user

    Args:
        owner_id: Owning user's id as text
        count: Number of budgets to insert
        is_archived: Whether the budgets are archived
    """
    async with TestSession() as session:
        session.add_all(
            [
                BaseBudget(
                    owner_id=uuid.UUID(owner_id),
                    name=f"Seeded {index}",
                    currency="CAD",
                    recurrence_freq=RecurrenceFreq.MONTHLY,
                    instance_length=1,
                    recurrence_dom=1,
                    is_archived=is_archived,
                )
                for index in range(count)
            ]
        )
        await session.commit()
