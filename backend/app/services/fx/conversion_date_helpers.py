"""The date and account a grouped transaction total converts by"""

import sqlalchemy as sa
from sqlalchemy import ColumnElement

from app.models.account import Account
from app.models.transaction import Transaction


def conversion_date(base_currency: str) -> ColumnElement:
    """Return the date a grouped transaction total converts at, or null for an account in the base currency

    An amount already in the base currency converts as itself whatever its date, so grouping by this
    rather than the transaction date sums such an account's days in the database, into one row for each
    other grouped column, rather than one row a day for each to be converted and added up in Python. A
    query selects and groups by the one expression this returns, so both read the same parameter

    Args:
        base_currency: The currency the totals convert into

    Returns:
        A SQLAlchemy expression on the transaction and its joined account
    """
    return sa.case((Account.currency == base_currency, sa.null()), else_=Transaction.dt)


def conversion_account(base_currency: str) -> ColumnElement:
    """Return the account a grouped transaction total converts by, or null for an account in the base currency

    An amount already in the base currency converts as itself whatever its account, so grouping by this
    rather than the account sums the base-currency accounts together in the database. Amounts in another
    currency keep their account, since each converts and rounds on its own. A query selects and groups by
    the one expression this returns, so both read the same parameter

    Args:
        base_currency: The currency the totals convert into

    Returns:
        A SQLAlchemy expression on the transaction and its joined account
    """
    return sa.case((Account.currency == base_currency, sa.null()), else_=Transaction.account_id)
