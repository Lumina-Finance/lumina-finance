"""Transaction overview aggregation service"""

import uuid
from datetime import date

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.routes.users.date_helpers import get_current_user_date
from app.schemas.transaction import TransactionsOverview
from app.services.fx import build_user_fx_converter
from app.services.fx.currency_exponent_helpers import get_currency_exponents
from app.services.transactions.overview.cash_flow import (
    convert_overview_daily_cash_flow,
    sum_overview_net_flow,
)
from app.services.transactions.overview.categories import convert_overview_top_categories
from app.services.transactions.overview.conversion import get_overview_accounts_by_id
from app.services.transactions.overview.outliers import OVERVIEW_OUTLIER_LIMIT, convert_overview_outliers
from app.services.transactions.overview.queries import (
    build_overview_transaction_filters,
    get_overview_cash_flow_rows,
    get_overview_category_total_rows,
    get_overview_outlier_candidate_rows,
)
from app.utils.date_window import require_optional_report_range


async def get_transactions_overview(
    db: AsyncSession,
    user: User,
    *,
    from_date: date | None = None,
    to_date: date | None = None,
    account_id: uuid.UUID | None = None,
) -> TransactionsOverview:
    """Return aggregated transaction metrics for the user's accessible accounts

    The service builds a shared transaction scope, runs separate aggregate
    queries for each overview panel, and reuses prefetched FX rates while each
    panel reports its own conversion status

    Args:
        db: Active database session
        user: Authenticated user requesting the overview
        from_date: Optional inclusive start date for the transaction window
        to_date: Optional inclusive end date for the transaction window
        account_id: Optional account filter applied within the user's accessible accounts

    Returns:
        Aggregated inflow, outflow, category, cash-flow, and outlier metrics for
        the selected transaction window

    Raises:
        HTTPException: Raised with 422 when a date is outside the window, ``from_date`` is after
            ``to_date`` or a range with a start covers over 20 years, reading a missing end as
            today as ``require_optional_report_range`` does
    """
    today = get_current_user_date(user)
    require_optional_report_range(from_date, to_date, today)

    transaction_filters = build_overview_transaction_filters(
        user.id,
        from_date=from_date,
        to_date=to_date,
        today=today,
        account_id=account_id,
    )

    # Check for any matching transaction before running the heavier overview aggregate queries
    matching_transaction_query = select(sa.literal(1)).where(transaction_filters).limit(1)
    has_matching_transactions = (await db.execute(matching_transaction_query)).scalar_one_or_none() is not None
    if not has_matching_transactions:
        return TransactionsOverview(
            total_inflow=None,
            total_outflow=None,
            top_categories=None,
            daily_cash_flow=None,
            outliers=None,
        )

    # Each overview panel uses the same transaction scope but needs a different aggregate shape
    cash_flow_rows = await get_overview_cash_flow_rows(db, transaction_filters, base_currency=user.base_currency)
    category_total_rows = await get_overview_category_total_rows(db, transaction_filters, base_currency=user.base_currency)
    outlier_candidate_rows = await get_overview_outlier_candidate_rows(db, transaction_filters, limit=OVERVIEW_OUTLIER_LIMIT)
    currency_conversion_rows = [*cash_flow_rows, *category_total_rows, *outlier_candidate_rows]
    accounts_by_id = await get_overview_accounts_by_id(db, currency_conversion_rows)
    shared_converter = build_user_fx_converter(
        db,
        await get_currency_exponents(db, {user.base_currency, *(account.currency for account in accounts_by_id.values())}),
    )

    # Prefetch rates once, then clone converter state so each panel reports its own FX status. A daily
    # cash flow row in the base currency carries no account and needs no rate
    await shared_converter.prefetch_rates(
        (accounts_by_id[row.account_id].currency, user.base_currency, row.date)
        for row in currency_conversion_rows
        if row.account_id is not None
    )
    top_categories, top_categories_fx_status = await convert_overview_top_categories(
        category_total_rows=category_total_rows,
        accounts_by_id=accounts_by_id,
        converter=shared_converter.clone(),
        base_currency=user.base_currency,
    )
    daily_cash_flow, daily_cash_flow_fx_status = await convert_overview_daily_cash_flow(
        cash_flow_rows=cash_flow_rows,
        accounts_by_id=accounts_by_id,
        converter=shared_converter.clone(),
        base_currency=user.base_currency,
        from_date=from_date,
        to_date=to_date,
    )
    total_inflow, total_outflow = sum_overview_net_flow(daily_cash_flow)
    outliers, outliers_fx_status = await convert_overview_outliers(
        db=db,
        transaction_filters=transaction_filters,
        outlier_candidate_rows=outlier_candidate_rows,
        converter=shared_converter.clone(),
        base_currency=user.base_currency,
    )

    return TransactionsOverview(
        total_inflow=total_inflow,
        total_outflow=total_outflow,
        net_flow_fx_status=daily_cash_flow_fx_status,
        top_categories=top_categories,
        top_categories_fx_status=top_categories_fx_status,
        daily_cash_flow=daily_cash_flow,
        daily_cash_flow_fx_status=daily_cash_flow_fx_status,
        outliers=outliers,
        outliers_fx_status=outliers_fx_status,
    )
