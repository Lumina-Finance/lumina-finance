"""Schemas for insights endpoint responses"""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator
from pydantic_core import PydanticCustomError

from app.schemas.fx import FxStatus
from app.schemas.request_model import RequestModel

NetWorthGroupKind = Literal["asset", "debt"]
InsightsComparisonPeriod = Literal["same_length", "previous_month", "previous_year"]
SavedInsightsRangeUnit = Literal["day", "week", "month", "quarter", "year"]

# this = current period to date, last = previous complete periods, past = rolling window
SavedInsightsRangeQualifier = Literal["this", "last", "past"]

# Guards a saved range against absurd look-backs while leaving room for any sensible window
SAVED_INSIGHTS_RANGE_MAX_AMOUNT = 999

# The most of each larger unit a saved range holds. That is as many as fit in the 20 years a report
# covers. Days and weeks need no entry, since the amount limit above is already inside 20 years for both
SAVED_INSIGHTS_RANGE_MAX_AMOUNT_BY_UNIT: dict[str, int] = {
    "month": 240,
    "quarter": 80,
    "year": 20,
}


class InsightsPeriodAtAGlanceResponse(BaseModel):
    """Compact payload for the insights Period At A Glance card"""

    income: int
    expenses: int
    income_expense_fx_status: FxStatus = Field(default_factory=FxStatus)
    net_worth_change: int
    net_worth_change_fx_status: FxStatus = Field(default_factory=FxStatus)
    top_category_name: str | None = None
    top_category_amount: int | None = None
    top_category_expense_total: int | None = None
    top_category_fx_status: FxStatus = Field(default_factory=FxStatus)
    biggest_change_name: str | None = None
    biggest_change_amount: int | None = None
    biggest_change_basis: int | None = None
    biggest_change_kind: Literal["expense", "income"] | None = None
    biggest_change_fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsFundFlowResponse(BaseModel):
    """Payload for the insights Fund Flow card."""

    income_sources: list[tuple[str, int]]
    expense_categories: list[tuple[str, int]]
    income_outflows: list[tuple[str, int]]
    expense_inflows: list[tuple[str, int]]
    income_source_count: int
    expense_category_count: int
    fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsIncomeExpenseBreakdownResponse(BaseModel):
    """Payload for the insights income/expense breakdown card

    Pie rows are ``(id, name, original_category_kind, amount)``
    ``expense_total`` and ``income_total`` are authoritative center totals
    after flipped refund/loss categories are netted against their original side
    """

    expense: list[tuple[str, str, str, int]]
    income: list[tuple[str, str, str, int]]
    expense_total: int
    income_total: int
    expense_increases: list[tuple[str, str, int, int, int]]
    expense_decreases: list[tuple[str, str, int, int, int]]
    income_increases: list[tuple[str, str, int, int, int]]
    income_decreases: list[tuple[str, str, int, int, int]]
    fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsCashFlowResponse(BaseModel):
    """Payload for the insights cash-flow card."""

    points: list[tuple[date, date, int, int]]
    fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsNetWorthResponse(BaseModel):
    """Payload for the insights net-worth card."""

    groups: list[tuple[str, str, NetWorthGroupKind]]
    baseline: list[int] = Field(default_factory=list)
    points: list[tuple[date, date, list[int]]]
    fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsSavingsRateTrendResponse(BaseModel):
    """Payload for the insights savings-rate trend card."""

    points: list[tuple[date, int, int]]
    fx_status: FxStatus = Field(default_factory=FxStatus)


class InsightsMerchantDistributionResponse(BaseModel):
    """Payload for the insights merchant distribution card."""

    merchants: list[tuple[str, str, int, int | None]]


class InsightsMerchantRankingResponse(BaseModel):
    """Payload for the insights merchant ranking card."""

    merchants: list[tuple[str, str, int, int, int]]


class InsightsMerchantsResponse(BaseModel):
    """Shared payload for insights merchant cards."""

    distribution: list[tuple[str, str, int, int | None]]
    ranking: list[tuple[str, str, int, int, int]]
    fx_status: FxStatus = Field(default_factory=FxStatus)


class SavedInsightsRangeCreate(RequestModel):
    """Payload for saving a named relative insights range"""

    name: str = Field(min_length=1, max_length=64)
    amount: int = Field(ge=1, le=SAVED_INSIGHTS_RANGE_MAX_AMOUNT)
    unit: SavedInsightsRangeUnit
    qualifier: SavedInsightsRangeQualifier = "past"

    @model_validator(mode="after")
    def _limit_range_to_twenty_years(self) -> SavedInsightsRangeCreate:
        """Refuse an amount whose unit makes the range cover over 20 years, except for This (one period)"""
        if self.qualifier != "this" and self.amount > SAVED_INSIGHTS_RANGE_MAX_AMOUNT_BY_UNIT.get(self.unit, self.amount):
            raise PydanticCustomError("range_too_long", "Range can cover at most 20 years")
        return self


class SavedInsightsRangeResponse(BaseModel):
    """A user's saved relative insights range"""

    id: uuid.UUID
    name: str
    amount: int
    unit: SavedInsightsRangeUnit
    qualifier: SavedInsightsRangeQualifier
    created_at: datetime

    model_config = {"from_attributes": True}
