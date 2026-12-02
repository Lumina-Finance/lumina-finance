"""The days a data export keeps, and how many dated rows they hold

Only rows that sit on a day follow the range: transactions by their date, budget periods by the day
they start and bank items by the day the bank gave them. Every other row is always exported whole, so
each file of a split export stands on its own
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, Select, and_, func, select, true, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_transaction import BankTransaction
from app.models.budget import BaseBudget, Budget
from app.models.transaction import Transaction
from app.models.user import User
from app.services.data_export.scope import is_personal_budget, personal_account_ids
from app.services.export_size import ExportTooLarge, find_latest_fitting_end
from app.utils.dates import resolve_timezone


@dataclass(frozen=True)
class ExportDateRange:
    """The days a data export keeps, both included, where None leaves that end open"""

    start: date | None = None
    end: date | None = None

    def keeps(self, day) -> ColumnElement[bool]:
        """Match the rows whose day column is inside the range"""
        conditions: list[ColumnElement[bool]] = [true()]
        if self.start is not None:
            conditions.append(day >= self.start)
        if self.end is not None:
            conditions.append(day <= self.end)
        return and_(*conditions)


def validate_date_range(date_range: ExportDateRange) -> None:
    """Refuse a range that ends before it starts

    Raises:
        HTTPException: Raised with 422 for a start after the end
    """
    if date_range.start is not None and date_range.end is not None and date_range.start > date_range.end:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Start date must be before end date")


def _dated_days(user_id: uuid.UUID) -> Select:
    """Select the day of every dated row the user owns personally, one row for each, across the three kinds of file"""
    transactions = select(Transaction.dt.label("day")).where(Transaction.account_id.in_(personal_account_ids(user_id)))
    budget_periods = (
        select(Budget.period_start.label("day")).join(BaseBudget, BaseBudget.id == Budget.base_budget_id).where(is_personal_budget(user_id))
    )
    bank_items = select(BankTransaction.observed_date.label("day")).where(
        BankTransaction.owner_id == user_id,
        BankTransaction.account_id.in_(personal_account_ids(user_id)),
        BankTransaction.observed_date.is_not(None),
    )
    return union_all(transactions, budget_periods, bank_items)


async def find_export_days(db: AsyncSession, user: User) -> tuple[date, date]:
    """Find the days an export of all time covers, from the earliest to the latest dated row the user owns

    A user with no dated row yet still gets two days to show, from the day their profile was created to today,
    both in their profile timezone

    Args:
        db: Active database session
        user: User exporting their data

    Returns:
        The first and last day
    """
    days = _dated_days(user.id).subquery("days")
    first, last = (await db.execute(select(func.min(days.c.day), func.max(days.c.day)))).one()
    if first is not None and last is not None:
        return first, last
    zone = resolve_timezone(user.tz)
    return user.created_at.astimezone(zone).date(), datetime.now(zone).date()


async def refuse_range_over_ceiling(db: AsyncSession, user_id: uuid.UUID, date_range: ExportDateRange, ceiling: int) -> None:
    """Refuse a range holding more dated rows than the ceiling, before any row is read

    Args:
        db: Session inside the export's snapshot
        user_id: User exporting their data
        date_range: The days the export keeps
        ceiling: The most dated rows one export may carry

    Raises:
        HTTPException: Raised with 422 when the range holds more rows than the ceiling, naming the
            latest end date that fits from its start
    """
    days = _dated_days(user_id).subquery("days")
    carried = await db.scalar(select(func.count()).select_from(days).where(date_range.keeps(days.c.day)))
    if (carried or 0) <= ceiling:
        return

    # Counted from the range's start with no end, so the answer is where the rows run out of room
    per_day = (
        select(days.c.day, func.count().label("rows"))
        .where(ExportDateRange(start=date_range.start).keeps(days.c.day))
        .group_by(days.c.day)
        .order_by(days.c.day)
    )
    result = await db.execute(per_day)
    raise ExportTooLarge(find_latest_fitting_end(((row.day, row.rows) for row in result), ceiling))
