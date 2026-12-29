"""User schemas"""

import uuid
from datetime import date, datetime, time
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.allowance_hook import AllowanceKind
from app.models.user import ImportRulesMode
from app.preferences import DateFormat
from app.schemas.auth import validate_iana_timezone
from app.schemas.fx import FxStatus
from app.schemas.limits import MAX_LISTED_IDS, MAX_PERSON_NAME_LENGTH, MAX_PROFILE_PICTURE_LENGTH, MAX_TIMEZONE_LENGTH
from app.schemas.profile_preferences import ProfilePreferences
from app.schemas.request_model import RequestModel

RUNWAY_THRESHOLD_MIN_MONTHS = 0
RUNWAY_THRESHOLD_MAX_MONTHS = 12
RUNWAY_THRESHOLD_STEP_MONTHS = 0.5
RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS = 2
RUNWAY_DEFAULT_RISKY_BELOW_MONTHS = 1
RUNWAY_DEFAULT_HEALTHY_AT_MONTHS = 3


class ReadOnlyNotice(BaseModel):
    """What the installed read-only check gave for the notice a read-only user sees on every page"""

    title: str
    reason: str

    # Given together or not at all, with the address an http or https one
    link_label: str | None
    link_url: str | None


class UserProfile(ProfilePreferences):
    """Full user profile returned by /users/me."""

    id: uuid.UUID
    email: str
    first_name: str
    last_name: str | None
    profile_pic: str | None
    tz: str
    base_currency: str
    created_at: datetime
    import_rules_mode: ImportRulesMode
    import_rules_either_direction: bool

    # When in the day, in the profile timezone, the user's bank connections sync on their own
    bank_sync_time: time

    # The sentence the installed allowance check gave when it refuses records in a currency other
    # than the main one, or None. Filled by build_user_profile, since the user row holds no such column
    foreign_currencies_refusal: str | None = None

    # The installed read-only check's answer when the user may only read their data, or None.
    # Filled by build_user_profile, since the user row holds no such column
    read_only: ReadOnlyNotice | None = None


class CacheScopeStatus(BaseModel):
    """Latest app-data cache timestamp for one scope."""

    changed_at: datetime | None
    last_change_from_current_session: bool = False


class CacheStatus(BaseModel):
    """Latest visible app-data changes and owner-local calculation boundary."""

    changed_at: datetime | None
    current_date: date
    calculation_date_token: str

    # A short digest of the sentence the installed allowance check gave when it refuses records in a
    # currency other than the main one, or None, so the browser refetches when the answer changes
    foreign_currencies_token: str | None

    # A short digest of the read-only check's answer, or None when the user is not read only, so the
    # browser refetches the profile when the answer is set, changed or lifted
    read_only_token: str | None
    next_calculation_boundary_at: datetime
    personal: CacheScopeStatus
    groups: dict[uuid.UUID, CacheScopeStatus] = Field(default_factory=dict)
    shared_changed_at: datetime | None
    server_version: str


class RatesStatus(BaseModel):
    """Digest of the recent exchange rates behind the converted figures the user has seen"""

    # None when the rates can't be read now, and the browser then treats them as changed
    digest: str | None


class DataExportDays(BaseModel):
    """The days an export of all the user's data covers"""

    # From the profile's creation to today when the user owns no row that sits on a day
    first: date
    last: date


class FeatureGrants(BaseModel):
    """The features the signed-in user may use"""

    features: list[AllowanceKind]


class UpdateProfileRequest(RequestModel):
    """Partial update for user profile. Only provided fields are changed."""

    first_name: str | None = Field(None, min_length=1, max_length=MAX_PERSON_NAME_LENGTH)
    last_name: str | None = Field(None, max_length=MAX_PERSON_NAME_LENGTH)
    profile_pic: str | None = Field(None, max_length=MAX_PROFILE_PICTURE_LENGTH)
    tz: str | None = Field(None, max_length=MAX_TIMEZONE_LENGTH)
    base_currency: str | None = Field(None, min_length=3, max_length=3)
    date_format: DateFormat | None = None
    import_rules_mode: ImportRulesMode | None = None
    import_rules_either_direction: bool | None = None
    bank_sync_time: time | None = None

    @field_validator("tz")
    @classmethod
    def validate_tz(cls, v: str | None) -> str | None:
        """Validate timezone names when provided."""
        if v is None:
            return v
        return validate_iana_timezone(v)

    @field_validator("bank_sync_time")
    @classmethod
    def validate_bank_sync_time(cls, v: time | None) -> time | None:
        """Take only a time on the hour or half hour, read in the profile timezone"""
        if v is not None and (v.minute not in (0, 30) or v.second or v.microsecond or v.tzinfo is not None):
            raise ValueError("Daily sync time must be on the hour or half hour")
        return v


class RunwayAccountsRequest(RequestModel):
    """Replacement set for active accounts in the user's runway selection."""

    account_ids: list[uuid.UUID] = Field(max_length=MAX_LISTED_IDS)


class RunwayThresholds(BaseModel):
    """User-configured runway status cutoffs."""

    risky_below_months: float = Field(
        RUNWAY_DEFAULT_RISKY_BELOW_MONTHS,
        ge=RUNWAY_THRESHOLD_MIN_MONTHS,
        le=RUNWAY_THRESHOLD_MAX_MONTHS,
    )
    healthy_at_months: float = Field(
        RUNWAY_DEFAULT_HEALTHY_AT_MONTHS,
        ge=RUNWAY_THRESHOLD_MIN_MONTHS,
        le=RUNWAY_THRESHOLD_MAX_MONTHS,
    )

    @model_validator(mode="after")
    def validate_thresholds(self) -> RunwayThresholds:
        """Validate threshold increments and minimum separation."""
        for value in (self.risky_below_months, self.healthy_at_months):
            if not _is_runway_threshold_step(value):
                msg = f"Runway thresholds must use {RUNWAY_THRESHOLD_STEP_MONTHS:g}-month increments"
                raise ValueError(msg)
        if self.healthy_at_months - self.risky_below_months < RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS:
            msg = f"Healthy threshold must be at least {RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS:g} months above risky"
            raise ValueError(msg)
        return self


class RunwaySettings(BaseModel):
    """Persisted runway settings."""

    account_ids: list[uuid.UUID]
    archived_account_ids: list[uuid.UUID] = Field(default_factory=list)
    thresholds: RunwayThresholds


class RunwayThresholdsRequest(RunwayThresholds, RequestModel):
    """The status cutoffs as the settings page sends them"""


class RunwaySettingsRequest(RunwaySettings, RequestModel):
    """The runway settings as the settings page sends them"""

    account_ids: list[uuid.UUID] = Field(max_length=MAX_LISTED_IDS)
    archived_account_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_LISTED_IDS)
    thresholds: RunwayThresholdsRequest


class RunwayAccountBalance(BaseModel):
    """Selected runway account balance converted to the user's base currency."""

    account_id: uuid.UUID
    balance: int


class RunwayResponse(BaseModel):
    """Runway projection in months

    How many months the user's selected active liquid balance covers at their
    trailing 12-month average monthly net expense across readable non-archived accounts
    """

    months: float | None
    reason: Literal["no_accounts", "insufficient_history"] | None
    avg_monthly_expense: int
    months_covered: int
    liquid_balance: int
    account_balances: list[RunwayAccountBalance] = Field(default_factory=list)
    thresholds: RunwayThresholds
    fx_status: FxStatus

    # Whether expenses in another currency were left out of the history, so a short history can be told from one made short by that
    expenses_withheld: bool = False


def _is_runway_threshold_step(value: float) -> bool:
    steps = value / RUNWAY_THRESHOLD_STEP_MONTHS
    return abs(steps - round(steps)) < 1e-9
