"""Net worth balance conversion helpers for dashboard widgets"""

import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.services.fx import FxConverter, build_user_fx_converter
from app.services.fx.currency_exponent_helpers import get_currency_exponents
from app.utils.dates import get_dates_in_range


async def get_dashboard_net_worth_fx_converter(
    db: AsyncSession,
    currencies: set[str],
) -> FxConverter:
    """Return an FX converter configured for dashboard net worth balances

    Args:
        db: Active database session
        currencies: Currency codes needed for conversion

    Returns:
        FX converter with minor-unit exponents loaded
    """
    currency_exponents = await get_currency_exponents(db, currencies)
    converter = build_user_fx_converter(db, currency_exponents)
    return converter


async def prefetch_dashboard_net_worth_fx_rates(
    converter: FxConverter,
    accounts: list[Account],
    *,
    base_currency: str,
    start_date: date,
    end_date: date,
) -> None:
    """Prefetch FX rates needed by dashboard net worth balances

    Args:
        converter: Request-scoped FX converter
        accounts: Accounts included in the dashboard scope
        base_currency: User base currency used for dashboard totals
        start_date: Inclusive rate start date
        end_date: Inclusive rate end date
    """
    # The chart converts every account's balance on each day of its window
    await converter.prefetch_rates(
        (currency, base_currency, rate_date)
        for currency in {account.currency for account in accounts}
        for rate_date in get_dates_in_range(start_date, end_date)
    )


async def get_converted_net_worth_balance_total(
    accounts_by_id: dict[uuid.UUID, Account],
    running_balances: dict[uuid.UUID, int],
    *,
    base_currency: str,
    rate_date: date,
    converter: FxConverter,
) -> int:
    """Return account balances converted and summed in the user's base currency

    Args:
        accounts_by_id: Account rows keyed by account ID
        running_balances: Account balances keyed by account ID
        base_currency: User base currency used for dashboard totals
        rate_date: Date used for FX conversion
        converter: Request-scoped FX converter

    Returns:
        Sum of balances that converted successfully
    """
    total = 0

    # Convert each running account balance before adding it to the base-currency total
    for account_id, account in accounts_by_id.items():
        converted_balance = await converter.convert_minor_units(
            running_balances[account_id],
            base=account.currency,
            quote=base_currency,
            rate_date=rate_date,
            owner_id=account.owner_id,
        )
        if converted_balance is not None:
            total += converted_balance
    return total
