"""Refusing an export too large to serve, naming the latest end date that fits"""

from collections.abc import Iterable
from datetime import date, timedelta

from fastapi import HTTPException, status

from app.utils.dates import format_day


def find_latest_fitting_end(days: Iterable[tuple[date, int]], ceiling: int) -> date | None:
    """Return the latest end date a range may have so the rows from its start fit under the ceiling

    Args:
        days: Each day holding rows from the range's start on, oldest first, with how many rows it holds
        ceiling: The most rows an export may carry

    Returns:
        The day before the first day whose rows push the total over the ceiling, or None when no day
        fits because the range's first day alone is over it
    """
    carried = 0
    first_day: date | None = None
    for day, rows in days:
        if first_day is None:
            first_day = day
        carried += rows
        if carried > ceiling:
            end = day - timedelta(days=1)
            return end if end >= first_day else None
    return None


def refuse_oversized_export(latest_fitting_end: date | None) -> HTTPException:
    """Return the 422 that tells the user an export is too large and how to shorten it

    Args:
        latest_fitting_end: The latest end date that fits from the chosen start, or None when none does
    """
    if latest_fitting_end is None:
        advice = "a shorter range"
    else:
        advice = f"an end date of {format_day(latest_fitting_end)} or earlier, or a shorter range"
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=f"This export is too large, so please choose {advice}",
    )
