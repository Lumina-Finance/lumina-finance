"""Budget utilization conversion helpers"""

import uuid
from typing import Any


def get_spend_rows_by_budget(spend_rows: list[Any]) -> dict[uuid.UUID, list[Any]]:
    """Return spend rows keyed by budget instance ID

    Args:
        spend_rows: Aggregated spend rows to group

    Returns:
        Spend rows keyed by budget instance identifier
    """
    spend_rows_by_budget: dict[uuid.UUID, list[Any]] = {}
    for row in spend_rows:
        spend_rows_by_budget.setdefault(row.id, []).append(row)
    return spend_rows_by_budget
