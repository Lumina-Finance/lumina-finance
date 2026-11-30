"""Refusing an export too large to serve, naming the latest end date that fits"""

from collections.abc import Iterable
from datetime import date, timedelta

from fastapi import HTTPException, Request, status
from fastapi.responses import JSONResponse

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


class ExportTooLarge(HTTPException):
    """A 422 saying an export is over the install's ceiling, carrying the latest end date that would fit

    The body keeps the sentence as `detail`, for a client that shows what it is given, and adds the
    date as data so the page can write it in the user's own date format
    """

    def __init__(self, latest_fitting_end: date | None) -> None:
        """Word the refusal for the latest end date that fits, or for none

        Args:
            latest_fitting_end: The latest end date that fits from the chosen start, or None when none does
        """
        if latest_fitting_end is None:
            advice = "a shorter range"
        else:
            advice = f"an end date of {format_day(latest_fitting_end)} or earlier, or a shorter range"
        super().__init__(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"This export is too large, so please choose {advice}",
        )
        self.latest_fitting_end = latest_fitting_end


def refuse_oversized_export(latest_fitting_end: date | None) -> ExportTooLarge:
    """Return the 422 that tells the user an export is too large and how to shorten it

    Args:
        latest_fitting_end: The latest end date that fits from the chosen start, or None when none does
    """
    return ExportTooLarge(latest_fitting_end)


async def handle_export_too_large(request: Request, exc: ExportTooLarge) -> JSONResponse:
    """Answer 422 with the sentence and the latest end date that fits, as `export_too_large.latest_end` in ISO form or null

    Args:
        request: The refused request
        exc: The refusal
    """
    latest_end = exc.latest_fitting_end.isoformat() if exc.latest_fitting_end else None
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail, "export_too_large": {"latest_end": latest_end}})
