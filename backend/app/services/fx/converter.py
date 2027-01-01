"""Foreign exchange conversion service"""

import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from itertools import pairwise

from app.schemas.fx import FxIssueReason, FxRateIssue, FxStatus
from app.services.fx.errors import FxProviderUnavailableError, FxRateNotFoundError
from app.services.fx.frankfurter_provider import FrankfurterProvider
from app.services.fx.provider import FxRateProvider
from app.services.fx.rate_cache import CachedFxRateProvider
from app.services.fx.used_pairs import record_used_pair
from app.utils.date_window import EARLIEST_ALLOWED_DATE, get_latest_calendar_today
from app.utils.money import convert_minor_units_between_currencies as convert_minor_units

# How far back a date with no published rate looks for one. Today's rate is not published until the
# afternoon in Europe, so a conversion uses the latest rate published on or before its date, if that
# is within this long before it
RATE_LOOKBACK = timedelta(days=7)

# The longest stretch without a conversion that one provider call reads through. A longer one splits the
# dates into two calls, so a few rows decades apart never load the years between. Asking for ten years of
# rates takes the provider about as long as asking for a week of them, and every call draws on the
# request's few seconds of provider time, so a shorter gap would cost more than it saves
LONGEST_GAP_IN_ONE_LOOKUP = timedelta(days=3650)


def _get_latest_rate_date() -> date:
    """Return the last date a rate can exist for, since none is published after today and a date takes the one before it

    Dates outside this and the earliest allowed date answer as rate not found without asking the
    provider. That also keeps one lookup to a bounded number of dates whatever the account holds
    """
    return get_latest_calendar_today() + RATE_LOOKBACK


def _get_lookup_runs(dates: Iterable[date]) -> list[list[date]]:
    """Return dates, oldest first, split wherever two neighbours are too far apart for one lookup"""
    ordered = sorted(dates)
    runs = [ordered[:1]]
    for earlier, later in pairwise(ordered):
        if later - earlier > LONGEST_GAP_IN_ONE_LOOKUP:
            runs.append([])
        runs[-1].append(later)
    return runs


@dataclass(frozen=True)
class FxRateKey:
    """Unique lookup key for request-scoped FX rate memoization"""

    date: date
    base: str
    quote: str


class FxConverter:
    """Convert minor-unit amounts with request-scoped FX rate memoization"""

    def __init__(
        self,
        *,
        provider: FxRateProvider | None = None,
        currency_exponents: dict[str, int] | None = None,
        user_id: uuid.UUID | None = None,
        withheld_reason: str | None = None,
        find_withheld_reason: Callable[[], Awaitable[str | None]] | None = None,
    ):
        """Initialize a converter with per-instance rate and failure memoization

        Args:
            provider: Provider asked for the rates the cache lacks, Frankfurter unless given
            currency_exponents: Minor-unit exponents keyed by currency code
            user_id: The signed-in user converting, or None outside a signed-in request
            withheld_reason: The sentence the installed check gives for refusing conversion between
                currencies, or None to convert. While set, an amount in another currency is left out
                rather than converted, except one from a record someone else owns
            find_withheld_reason: Looks the sentence up, called once before the first conversion between
                currencies, so a request that converts nothing never asks
        """
        self.cached_provider = CachedFxRateProvider(provider or FrankfurterProvider())
        self.currency_exponents = currency_exponents or {}
        self.user_id = user_id
        self.withheld_reason = withheld_reason
        self.find_withheld_reason = find_withheld_reason
        self.has_withheld = False

        # How many amounts were left out so far, so a caller can tell whether a stretch of conversions left any out
        self.withheld_count = 0
        self.rates: dict[FxRateKey, Decimal] = {}
        self.failed_rates: dict[FxRateKey, FxIssueReason] = {}
        self.recorded_failed_rates: set[FxRateKey] = set()
        self.used_failure_reasons: list[FxIssueReason] = []
        self.used_fx = False
        self.success_count = 0
        self.missing_pairs: list[FxRateIssue] = []

        # Pairs already recorded as in use, so a request's many conversions of one pair record it once
        self.recorded_pairs: set[tuple[str, str]] = set()

    def clone(self) -> FxConverter:
        """Return a converter that shares this one's loaded rates and failures and keeps its own status

        Lets several metrics of one request share their lookups while each reports its own status. A
        rate either one looks up later answers both
        """
        cloned = FxConverter(
            provider=self.cached_provider.provider,
            currency_exponents=self.currency_exponents,
            user_id=self.user_id,
            withheld_reason=self.withheld_reason,
            find_withheld_reason=self.find_withheld_reason,
        )
        cloned.rates = self.rates
        cloned.failed_rates = self.failed_rates
        cloned.recorded_pairs = self.recorded_pairs
        return cloned

    def withholds(self, owner_id: uuid.UUID | None = None) -> bool:
        """Return whether an amount in another currency from a record is left out instead of converted

        Args:
            owner_id: The record's owner, or None for an amount that is the user's own, since the
                check is asked only about what the user owns
        """
        return self.withheld_reason is not None and owner_id in (None, self.user_id)

    async def _settle_withheld_reason(self) -> None:
        """Look the reason up the first time a conversion between currencies is asked for"""
        if self.find_withheld_reason is not None:
            self.withheld_reason = await self.find_withheld_reason()
            self.find_withheld_reason = None

    async def convert_minor_units(
        self,
        amount: int,
        *,
        base: str,
        quote: str,
        rate_date: date,
        owner_id: uuid.UUID | None = None,
    ) -> int | None:
        """Convert a minor-unit amount into a target currency

        Args:
            amount: Source amount in base currency minor units
            base: Source currency code
            quote: Target currency code
            rate_date: Date for the conversion rate
            owner_id: The owner of the record the amount comes from. Someone else's converts even while
                the converter withholds. None for an amount that is the user's own

        Returns:
            Converted amount in quote currency minor units, or None when the rate is unavailable or the
            conversion is withheld
        """
        normalized_base = base.upper()
        normalized_quote = quote.upper()
        if normalized_base == normalized_quote:
            return amount
        if amount == 0:
            return 0
        await self._settle_withheld_reason()
        if self.withholds(owner_id):
            self.has_withheld = True
            self.withheld_count += 1
            return None

        self.used_fx = True
        await self._record_pair(normalized_base, normalized_quote)
        key = FxRateKey(rate_date, normalized_base, normalized_quote)
        if key in self.failed_rates:
            self._record_missing_pair(key, self.failed_rates[key])
            return None

        try:
            rate = await self._get_rate(key)
        except FxRateNotFoundError:
            self.failed_rates[key] = "rate_not_found"
            self._record_missing_pair(key, "rate_not_found")
            return None
        except FxProviderUnavailableError:
            self.failed_rates[key] = "provider_unavailable"
            self._record_missing_pair(key, "provider_unavailable")
            return None

        converted_amount = convert_minor_units(
            amount,
            rate=rate,
            base_exponent=self.currency_exponents[normalized_base],
            quote_exponent=self.currency_exponents[normalized_quote],
        )
        return converted_amount

    async def prefetch_rates(self, conversions: Iterable[tuple[str, str, date]]) -> None:
        """Load the rates some conversions need, in as few provider calls as their dates allow

        Only the dates given are kept, so what this holds follows the rows a request converts and not
        the years between them

        Args:
            conversions: Source currency, target currency and rate date of each conversion to come, in
                any order and with repeats. The date is not read when the two currencies are the same,
                since a total already in the target currency carries none
        """
        latest_rate_date = _get_latest_rate_date()
        dates_by_pair: dict[tuple[str, str], set[date]] = {}
        for base, quote, rate_date in conversions:
            normalized_base = base.upper()
            normalized_quote = quote.upper()
            if normalized_base != normalized_quote and EARLIEST_ALLOWED_DATE <= rate_date <= latest_rate_date:
                dates_by_pair.setdefault((normalized_base, normalized_quote), set()).add(rate_date)
        if not dates_by_pair:
            return

        # Prefetching can't tell someone else's amount from the user's own. While withholding, only amounts
        # others own convert, and each looks its rate up on its own
        await self._settle_withheld_reason()
        if self.withheld_reason is not None:
            return

        lookups: list[tuple[str, str, list[date]]] = []
        for (base, quote), pair_dates in sorted(dates_by_pair.items()):
            await self._record_pair(base, quote)
            lookups.extend((base, quote, dates) for dates in _get_lookup_runs(pair_dates))

        # Lookups reaching the newest dates go first, so every pair's recent amounts get the provider's
        # time for the request before any pair's old ones
        for base, quote, dates in sorted(lookups, key=lambda lookup: lookup[2][-1], reverse=True):
            await self._load_rates(base, quote, dates)

    async def _load_rates(self, base: str, quote: str, dates: list[date]) -> None:
        """Store a rate or the reason there is none for each date, from one provider call

        Args:
            base: Normalized source currency code
            quote: Normalized target currency code
            dates: Dates to load, oldest first
        """
        missing_reason: FxIssueReason = "rate_not_found"
        try:
            rates = await self._fetch_latest_rates(base, quote, dates)
        except FxRateNotFoundError:
            rates = {}
        except FxProviderUnavailableError:
            rates = {}
            missing_reason = "provider_unavailable"

        for rate_date in dates:
            key = FxRateKey(rate_date, base, quote)
            if rate_date in rates:
                self.rates[key] = rates[rate_date]
            else:
                self.failed_rates[key] = missing_reason

    def get_status(self) -> FxStatus:
        """Return the conversion status accumulated by this converter

        Returns:
            FX conversion status for all conversions attempted by this converter
        """
        # The sentence rides along whichever state the conversions that did happen leave, so a total that
        # left some amounts out and failed to convert others says both
        reason = self.withheld_reason if self.has_withheld else None
        if not self.used_fx:
            status = FxStatus(state="none", withheld_reason=reason)
            return status
        if not self.missing_pairs:
            status = FxStatus(state="complete", withheld_reason=reason)
            return status
        if self.success_count == 0 and all(reason_for == "provider_unavailable" for reason_for in self.used_failure_reasons):
            status = FxStatus(state="unavailable", missing_pairs=self.missing_pairs, withheld_reason=reason)
            return status

        status = FxStatus(state="incomplete", missing_pairs=self.missing_pairs, withheld_reason=reason)
        return status

    async def _get_rate(self, key: FxRateKey) -> Decimal:
        """Return a cached rate or fetch it from the provider

        Args:
            key: Currency pair and date lookup key

        Returns:
            Quote currency units per one base currency unit

        Raises:
            FxRateNotFoundError: No rate was published on the date or within the lookback before it
            FxProviderUnavailableError: The provider couldn't be reached
        """
        if key not in self.rates:
            if not EARLIEST_ALLOWED_DATE <= key.date <= _get_latest_rate_date():
                raise FxRateNotFoundError(f"No FX rate found for {key.base}/{key.quote} on {key.date.isoformat()}")
            rates = await self._fetch_latest_rates(key.base, key.quote, [key.date])
            if key.date not in rates:
                raise FxRateNotFoundError(f"No FX rate found for {key.base}/{key.quote} on {key.date.isoformat()}")
            self.rates[key] = rates[key.date]
        self.success_count += 1
        return self.rates[key]

    async def _fetch_latest_rates(self, base: str, quote: str, dates: list[date]) -> dict[date, Decimal]:
        """Return each date's rate, which is the latest published on or before it within the lookback

        Asks the provider once, from the lookback before the first date to the last, since a date with
        no rate of its own, such as today before the afternoon in Europe, takes the one before it

        Args:
            base: Normalized source currency code
            quote: Normalized target currency code
            dates: Dates to find a rate for, oldest first

        Returns:
            Rates keyed by calendar date, leaving out dates with none inside the lookback
        """
        # The days whose published rate each date can take, the date itself first
        days_to_try = {rate_date: [rate_date - timedelta(days=days_back) for days_back in range(RATE_LOOKBACK.days + 1)] for rate_date in dates}
        published = await self.cached_provider.get_rates(
            base,
            quote,
            dates[0] - RATE_LOOKBACK,
            dates[-1],
            days=sorted({day for days in days_to_try.values() for day in days}),
        )

        rates: dict[date, Decimal] = {}
        for rate_date, days in days_to_try.items():
            latest_date = next((day for day in days if day in published), None)
            if latest_date is not None:
                rates[rate_date] = published[latest_date]
        return rates

    async def _record_pair(self, base: str, quote: str) -> None:
        """Record a pair the signed-in user's request converts, once for this converter and its clones

        Args:
            base: Normalized source currency code
            quote: Normalized target currency code
        """
        if (base, quote) not in self.recorded_pairs:
            self.recorded_pairs.add((base, quote))
            await record_used_pair(base, quote)

    def _record_missing_pair(self, key: FxRateKey, reason: FxIssueReason) -> None:
        """Record a failed currency pair once for the converter status

        Args:
            key: Currency pair and date lookup key that could not be converted
            reason: Reason the provider could not supply the rate
        """
        if key not in self.recorded_failed_rates:
            self.recorded_failed_rates.add(key)
            self.used_failure_reasons.append(reason)
        if any(pair.base == key.base and pair.quote == key.quote for pair in self.missing_pairs):
            return

        issue = FxRateIssue(
            base=key.base,
            quote=key.quote,
        )
        self.missing_pairs.append(issue)
