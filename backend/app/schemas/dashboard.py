"""Dashboard schemas"""

import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.fx import FxStatus
from app.schemas.institution import InstitutionResponse
from app.schemas.limits import MAX_LISTED_IDS
from app.schemas.request_model import RequestModel
from app.schemas.transaction import TransactionResponse

RangeKind = Literal["WTD", "MTD", "QTD", "YTD"]


class CategoryBreakdownEntry(BaseModel):
    """One category's contribution to the spending/income breakdown widget

    ``amount`` is a positive minor-unit total. Rows are sign-directed, while
    ``category_kind`` preserves the category's original income/expense kind
    """

    category_id: uuid.UUID
    name: str
    category_kind: str
    amount: int


class SpendingBreakdownResponse(BaseModel):
    """Category-level expense and income totals for the given range

    Both breakdowns are served in one payload so the widget's spending/income
    toggle can flip instantly without refetching. ``range`` picks the calendar
    period (WTD / MTD / QTD / YTD) — the boundaries match the spending
    comparison endpoint's current-period slots. Entries are sorted largest-
    first and compacted with an Other slice for the dashboard widget
    ``expense_total`` and ``income_total`` are authoritative center totals
    after flipped refund/loss categories are netted against their original side
    ``fx_status`` reports whether conversions were complete, incomplete,
    unavailable, or unnecessary
    """

    range: RangeKind
    expense: list[CategoryBreakdownEntry]
    income: list[CategoryBreakdownEntry]
    expense_total: int
    income_total: int
    fx_status: FxStatus


class SpendingComparisonResponse(BaseModel):
    """Current-period vs. prior-period cumulative expense series for the spending widget

    ``slot_labels`` spans the full current period (7 days for WTD, N days
    for MTD where N = current month's length, all weeks of the current
    quarter for QTD, 12 months for YTD) and drives the chart's x-axis

    ``current`` / ``previous`` are cumulative positive minor-unit totals in
    the user's base currency. Foreign-currency account activity is converted
    when needed. They contain only the slots with real data — ``current``
    stops at today, and ``previous`` stops at the prior period's last day
    (so it can be shorter than ``current`` for MTD when the prior month had
    fewer days, or up to ``len(slot_labels)`` otherwise). The frontend zips
    by index and treats missing trailing entries as no data
    ``average_periods`` is how many completed earlier periods the average
    may draw on: the latest 12 weeks, 12 months, 4 quarters or 3 years, fewer
    when the history is shorter. A period counts only when it starts on or
    after the user's first expense or income transaction. It is always sent,
    since it needs no history or rates, and it includes periods that turn out
    to have no spending
    ``average_sums`` / ``average_counts`` give, per slot, the sum of the
    cumulative totals of those periods that have that slot and how many of
    them there are, so a screen divides them and rounds the average in the
    direction its figure needs. A period with no spending at all is left out
    of both, as runway leaves out months with no expense outflow, while one
    that spends only later in its span counts with zero for its early slots.
    They are filled only when the request asks for the average, and are
    otherwise empty, as they are when no period has spending, and never
    longer than ``slot_labels``
    ``average_fx_status`` reports the conversions of those periods alone, so
    a missing old rate flags the average without touching ``fx_status``
    ``fx_status`` reports whether conversions were complete, incomplete,
    unavailable, or unnecessary
    """

    range: RangeKind
    slot_labels: list[str]
    current: list[int]
    previous: list[int]
    average_periods: int = 0
    average_sums: list[int] = []
    average_counts: list[int] = []
    fx_status: FxStatus
    average_fx_status: FxStatus = FxStatus()


class MonthlyIncomeExpense(BaseModel):
    """One entry in the savings-rate history — raw totals for a single calendar month

    Carries the absolute values of income and expenses so the frontend can
    derive the rate and distinguish the three zero-income cases (real rate,
    ``-inf`` when expenses exist without income, ``0`` when both are zero)
    """

    month: date
    income: int
    expenses: int


class CreditWidgetResponse(BaseModel):
    """Credit usage totals across every readable credit account

    - `credit_limit_total` sums `credit_limit` across readable revolving-credit
      accounts that are not archived, converted to the user's base currency when needed
    - `credit_used` flips negative account balances into positive usage and
      treats positive stored-credit balances as zero used
    - `fx_status` reports whether foreign-currency conversions were complete,
      incomplete, unavailable, or unnecessary
    """

    credit_limit_total: int
    credit_used: int
    fx_status: FxStatus

    # Whether a credit limit in another currency was left out of the total, so a total of nothing can be told from no limits set
    limit_withheld: bool = False


class CreditUtilizationAccount(BaseModel):
    """A credit account the dashboard credit widget can count, and whether the user counts it"""

    id: uuid.UUID
    name: str
    is_counted: bool

    # What the chooser's rows show beside the name, so the user can tell cards apart
    account_type: str
    institution: InstitutionResponse | None


class CreditUtilizationResponse(CreditWidgetResponse):
    """Credit totals for only the accounts the user counts toward the dashboard credit widget

    `accounts` lists every readable credit account that has a limit, counted or not, sorted by name
    """

    accounts: list[CreditUtilizationAccount]


class ReplaceCreditExcludedAccountsRequest(RequestModel):
    """The credit accounts the user leaves out of the widget's utilization"""

    account_ids: list[uuid.UUID] = Field(max_length=MAX_LISTED_IDS)


class NetWorthWidgetResponse(BaseModel):
    """Net worth totals and trend for the dashboard net worth widget

    - `current_net_worth` is the sum of latest signed balances across every readable
      non-archived account converted to the user's base currency when needed
    - `net_worth_history` is a day-by-day series of net worth over the last
      `net_worth_window_days` days (length = `net_worth_window_days`, index 0 =
      earliest day, final index = today). Forward-filled from
      `AccountBalanceSnapshot` rows so days without activity carry the previous
      day's balance
    - `fx_status` reports whether foreign-currency conversions were complete,
      incomplete, unavailable, or unnecessary
    """

    current_net_worth: int
    net_worth_history: list[int]
    net_worth_window_days: int
    fx_status: FxStatus


class SavingsRateWidgetResponse(BaseModel):
    """Savings-rate history for the dashboard savings-rate widget

    `savings_rate_history` is a per-month series of raw income and expense
    totals covering the current (in-progress) calendar month plus the prior
    six months, ordered oldest-first. Foreign-currency account activity is
    converted to the user's base currency when needed. The rate itself is
    derived on the frontend so it can handle the three zero-income cases
    (real rate, ``-inf`` when expenses exist without income, ``0`` when both
    are zero) without having to serialize non-finite floats
    `fx_status` reports whether conversions were complete, incomplete,
    unavailable, or unnecessary
    """

    savings_rate_history: list[MonthlyIncomeExpense]
    fx_status: FxStatus


class RecentActivityWidgetResponse(BaseModel):
    """Recent transaction rows for the dashboard recent activity widget."""

    recent_transactions: list[TransactionResponse]
    transaction_window_days: int
