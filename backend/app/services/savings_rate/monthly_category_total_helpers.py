"""Savings-rate monthly category total helpers"""

import uuid
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.base import CategoryKind
from app.models.category import Category
from app.models.transaction import COUNTED_TRANSACTION, Transaction
from app.schemas.fx import FxStatus
from app.services.fx import build_user_fx_converter
from app.services.fx.conversion_date_helpers import conversion_date
from app.services.fx.currency_exponent_helpers import get_currency_exponents

SavingsRateMonthlyCategoryTotalsByKey = dict[tuple[date, uuid.UUID], int]


async def get_converted_savings_rate_monthly_category_totals(
    db: AsyncSession,
    accounts: list[Account],
    base_currency: str,
    start_month: date,
    window_end: date,
) -> tuple[SavingsRateMonthlyCategoryTotalsByKey, FxStatus]:
    """Return converted monthly category totals before sign classification

    Args:
        db: Active database session
        accounts: Accounts included in the savings-rate calculation
        base_currency: User base currency used for converted values
        start_month: Inclusive month start for the savings-rate window
        window_end: Exclusive savings-rate window end date

    Returns:
        Converted monthly category totals and FX conversion status
    """
    if not accounts:
        monthly_totals: SavingsRateMonthlyCategoryTotalsByKey = {}
        fx_status = FxStatus()
        return monthly_totals, fx_status

    account_ids = [account.id for account in accounts]
    month_start_expr = func.date_trunc("month", Transaction.dt).label("month_start")
    rate_date = conversion_date(base_currency)

    # Load monthly category totals grouped by account currency and conversion date for FX conversion
    result = await db.execute(
        select(
            month_start_expr,
            Category.id.label("category_id"),
            rate_date.label("date"),
            Account.currency.label("account_currency"),
            Account.group_id,
            func.sum(Transaction.amount).label("total"),
        )
        .join(Category, Transaction.category_id == Category.id)
        .join(Account, Transaction.account_id == Account.id)
        .where(
            Transaction.account_id.in_(account_ids),
            COUNTED_TRANSACTION,
            Category.kind.in_([CategoryKind.INCOME, CategoryKind.EXPENSE]),
            Transaction.dt >= start_month,
            Transaction.dt < window_end,
        )
        .group_by(month_start_expr, Category.id, rate_date, Account.currency, Account.group_id),
    )
    monthly_category_rows = result.all()
    converter = build_user_fx_converter(
        db,
        await get_currency_exponents(db, {base_currency, *(account.currency for account in accounts)}),
    )
    await converter.prefetch_rates((row.account_currency, base_currency, row.date) for row in monthly_category_rows)

    totals: SavingsRateMonthlyCategoryTotalsByKey = {}

    # Convert grouped totals into the user's base currency and merge rows by month and category
    for row in monthly_category_rows:
        converted_total = await converter.convert_minor_units(
            int(row.total or 0),
            base=row.account_currency,
            quote=base_currency,
            rate_date=row.date,
            group_id=row.group_id,
        )
        if converted_total is None:
            continue

        month = row.month_start.date() if hasattr(row.month_start, "date") else row.month_start
        key = (month, row.category_id)
        totals[key] = totals.get(key, 0) + converted_total

    fx_status = converter.get_status()
    return totals, fx_status
