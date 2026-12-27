import asyncio
import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest

from app.schemas.fx import FxRateIssue, FxStatus
from app.services.fx import (
    FrankfurterProvider,
    FxConverter,
    FxProviderUnavailableError,
    FxRateKey,
    FxRateNotFoundError,
    FxRateRejectedError,
    FxRateResponseError,
    convert_minor_units,
)
from app.services.fx.converter import RATE_LOOKBACK
from app.services.fx.frankfurter_provider import DEFAULT_FX_PROVIDER_RETRY_DELAY_SECONDS
from app.services.fx.lookup_budget import FxLookupBudget, use_lookup_budget
from app.utils import date_window
from tests.services.fx.fakes import FakeProvider


def _converter(provider: FakeProvider) -> FxConverter:
    """Return a USD to CAD converter over a provider"""
    return FxConverter(provider=provider, currency_exponents={"USD": 2, "CAD": 2})


def _usd_to_cad(*rate_dates: date) -> list[tuple[str, str, date]]:
    """Return the USD to CAD conversions to prefetch for some dates"""
    return [("USD", "CAD", rate_date) for rate_date in rate_dates]


def _series(*items: tuple[str, float]) -> list[dict]:
    """Return a Frankfurter range payload for USD to CAD from date and rate pairs"""
    return [{"date": rate_date, "base": "USD", "quote": "CAD", "rate": rate} for rate_date, rate in items]


async def test_converter_reuses_rate_within_one_request():
    """Repeated pair/date conversions fetch the provider rate once."""
    rate_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {rate_date: Decimal("1.375")}})
    converter = _converter(provider)

    first = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)
    second = await converter.convert_minor_units(20_00, base="USD", quote="CAD", rate_date=rate_date)

    assert first == 13_75
    assert second == 27_50
    assert provider.calls == [("USD", "CAD", rate_date - RATE_LOOKBACK, rate_date)]
    assert converter.get_status().state == "complete"


async def test_converter_reports_missing_pair_once():
    """Missing rates are memoized as failures and reported in detail."""
    rate_date = date(2026, 5, 30)
    provider = FakeProvider(errors={("ABC", "CAD"): FxRateNotFoundError()})
    converter = FxConverter(
        provider=provider,
        currency_exponents={"ABC": 2, "CAD": 2},
    )

    first = await converter.convert_minor_units(10_00, base="ABC", quote="CAD", rate_date=rate_date)
    second = await converter.convert_minor_units(20_00, base="ABC", quote="CAD", rate_date=rate_date)

    assert first is None
    assert second is None
    assert len(provider.calls) == 1
    assert converter.get_status() == FxStatus(
        state="incomplete",
        missing_pairs=[FxRateIssue(base="ABC", quote="CAD")],
    )


async def test_converter_reports_provider_unavailable_when_all_fx_fails():
    """Provider failures mark the whole FX calculation unavailable when nothing converts."""
    provider = FakeProvider(errors={("USD", "CAD"): FxProviderUnavailableError()})
    converter = _converter(provider)

    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=date(2026, 5, 30))

    assert converted is None
    assert converter.get_status() == FxStatus(
        state="unavailable",
        missing_pairs=[FxRateIssue(base="USD", quote="CAD")],
    )


async def test_converter_prefetches_range_rates_once():
    """Prefetched date-window rates avoid per-day provider lookups."""
    start_date = date(2026, 5, 29)
    end_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {start_date: Decimal("1.37"), end_date: Decimal("1.375")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(start_date, end_date))
    first = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=start_date)
    second = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=end_date)

    assert first == 13_70
    assert second == 13_75
    assert provider.calls == [("USD", "CAD", start_date - RATE_LOOKBACK, end_date)]


async def test_converter_reports_missing_prefetched_dates_when_used():
    """Dates with no rate in a prefetched range are reported only when conversion needs them."""
    start_date = date(2026, 5, 29)
    end_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {end_date: Decimal("1.375")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(start_date, end_date))
    unused_missing = await converter.convert_minor_units(0, base="USD", quote="CAD", rate_date=start_date)
    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=end_date)

    assert unused_missing == 0
    assert converted == 13_75
    assert converter.get_status() == FxStatus(state="complete")


@pytest.mark.parametrize("lookup", ["convert", "prefetch"])
async def test_converter_reports_a_rejected_lookup_as_a_missing_pair(lookup):
    """A request the provider refused leaves the amount out as a missing pair, never failing the panel"""
    rate_date = date(2026, 5, 30)
    provider = FakeProvider(errors={("USD", "CAD"): FxRateRejectedError()})
    converter = _converter(provider)

    if lookup == "prefetch":
        await converter.prefetch_rates(_usd_to_cad(rate_date))
    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)

    assert converted is None
    assert len(provider.calls) == 1
    assert converter.get_status() == FxStatus(
        state="incomplete",
        missing_pairs=[FxRateIssue(base="USD", quote="CAD")],
    )


@pytest.mark.parametrize("lookup", ["convert", "prefetch"])
async def test_converter_converts_a_day_with_no_rate_at_the_latest_earlier_rate(lookup):
    """Today's rate is not published until the afternoon in Europe, so it takes the latest one before it

    The day before has none either, so the rate two days back is the latest, not the older one
    """
    rate_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {rate_date - timedelta(days=3): Decimal("1.20"), rate_date - timedelta(days=2): Decimal("1.30")}})
    converter = _converter(provider)

    if lookup == "prefetch":
        await converter.prefetch_rates(_usd_to_cad(rate_date - timedelta(days=1), rate_date))
    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)

    assert converted == 13_00
    assert converter.get_status() == FxStatus(state="complete")


@pytest.mark.parametrize("lookup", ["convert", "prefetch"])
@pytest.mark.parametrize(("days_back", "is_converted"), [(7, True), (8, False)])
async def test_converter_looks_back_a_week_and_no_further(lookup, days_back, is_converted):
    """A rate published 7 days before the day is used, and one 8 days before is a missing rate"""
    rate_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {rate_date - timedelta(days=days_back): Decimal("1.30")}})
    converter = _converter(provider)

    if lookup == "prefetch":
        await converter.prefetch_rates(_usd_to_cad(rate_date))
    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)

    assert converted == (13_00 if is_converted else None)
    assert converter.get_status() == (
        FxStatus(state="complete") if is_converted else FxStatus(state="incomplete", missing_pairs=[FxRateIssue(base="USD", quote="CAD")])
    )


async def test_converter_never_uses_a_rate_published_after_the_day():
    """A day before the first published rate has none, even with a rate published the next day"""
    rate_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {rate_date - timedelta(days=1): Decimal("1.30")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(rate_date - timedelta(days=2), rate_date - timedelta(days=1)))
    before_rate = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date - timedelta(days=2))
    on_rate = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date - timedelta(days=1))

    assert before_rate is None
    assert on_rate == 13_00


async def test_converter_measures_the_lookback_from_each_day_of_a_range():
    """In one range the earlier day is 7 days after the rate and converts, the later is 8 days after and does not"""
    end_date = date(2026, 5, 30)
    provider = FakeProvider({("USD", "CAD"): {end_date - timedelta(days=8): Decimal("1.30")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(end_date - timedelta(days=1), end_date))
    earlier = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=end_date - timedelta(days=1))
    later = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=end_date)

    assert earlier == 13_00
    assert later is None


@pytest.mark.parametrize(("gap_days", "lookups"), [(3650, 1), (3651, 2)])
async def test_prefetch_splits_neighbouring_dates_over_ten_years_apart_and_keeps_only_the_dates_given(gap_days, lookups):
    """Dates each ten years from the next take one lookup, and a gap a day longer splits them, the newest first"""
    newest = date(2026, 5, 30)
    middle = newest - timedelta(days=3650)
    oldest = middle - timedelta(days=gap_days)
    provider = FakeProvider({("USD", "CAD"): {oldest: Decimal("1.1"), middle: Decimal("1.2"), newest: Decimal("1.4")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(middle, oldest, newest, oldest))

    assert converter.rates == {
        FxRateKey(oldest, "USD", "CAD"): Decimal("1.1"),
        FxRateKey(middle, "USD", "CAD"): Decimal("1.2"),
        FxRateKey(newest, "USD", "CAD"): Decimal("1.4"),
    }
    assert converter.failed_rates == {}
    assert provider.calls == (
        [("USD", "CAD", oldest - RATE_LOOKBACK, newest)]
        if lookups == 1
        else [("USD", "CAD", middle - RATE_LOOKBACK, newest), ("USD", "CAD", oldest - RATE_LOOKBACK, oldest)]
    )


async def test_prefetch_failing_for_the_oldest_dates_still_converts_the_newest():
    """An outage part way through a prefetch leaves out only the amounts whose own lookup failed"""
    newest = date(2026, 5, 30)
    oldest = date(1990, 5, 30)

    class _FailsForOldDates(FakeProvider):
        """Provider that goes down after answering for the newest date"""

        async def get_rates(self, base, quote, start_date, end_date):
            """Answer for the newest date and fail for any other"""
            rates = await super().get_rates(base, quote, start_date, end_date)
            if end_date != newest:
                raise FxProviderUnavailableError()
            return rates

    provider = _FailsForOldDates({("USD", "CAD"): {newest: Decimal("1.4")}})
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(oldest, newest))
    recent = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=newest)
    old = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=oldest)

    assert recent == 14_00
    assert old is None
    assert converter.failed_rates == {FxRateKey(oldest, "USD", "CAD"): "provider_unavailable"}
    assert len(provider.calls) == 2


async def test_converter_and_its_clone_share_later_lookups_and_keep_their_own_status():
    """A rate or a missing one that either converter looks up after cloning answers both without asking again"""
    rate_date = date(2026, 5, 30)
    missing_date = date(2026, 3, 30)
    provider = FakeProvider({("USD", "CAD"): {rate_date: Decimal("1.5")}})
    shared = _converter(provider)
    clone = shared.clone()

    from_clone = await clone.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)
    missing_from_shared = await shared.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=missing_date)
    clone_status = clone.get_status()
    from_shared = await shared.convert_minor_units(20_00, base="USD", quote="CAD", rate_date=rate_date)
    missing_from_clone = await clone.convert_minor_units(20_00, base="USD", quote="CAD", rate_date=missing_date)

    assert (from_clone, from_shared) == (15_00, 30_00)
    assert (missing_from_shared, missing_from_clone) == (None, None)
    assert len(provider.calls) == 2
    assert clone_status == FxStatus(state="complete")

    # Each reports the pair missing once it leaves an amount out itself, though only one looked the rate up
    missing_pair = FxStatus(state="incomplete", missing_pairs=[FxRateIssue(base="USD", quote="CAD")])
    assert (shared.get_status(), clone.get_status()) == (missing_pair, missing_pair)


async def test_converter_clone_starts_with_its_own_status():
    """A metric's missing pair does not leak into the status of a converter cloned from the same prefetch"""
    shared = _converter(FakeProvider(errors={("USD", "CAD"): FxRateNotFoundError()}))
    await shared.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=date(2026, 5, 30))

    clone = shared.clone()

    assert shared.get_status().state == "incomplete"
    assert clone.get_status() == FxStatus(state="none")


async def test_prefetch_asks_only_for_the_dates_a_rate_can_exist_for(freeze_now):
    """The first and last dates a rate can exist for are looked up, and the day beyond each never is"""
    freeze_now(date_window, datetime(2026, 6, 9, 23, 30, tzinfo=UTC))
    first, last = date(1900, 1, 1), date(2026, 6, 17)
    provider = FakeProvider()
    converter = _converter(provider)

    await converter.prefetch_rates(_usd_to_cad(date(1, 1, 3), first - timedelta(days=1), first, last, last + timedelta(days=1), date.max))

    assert set(converter.failed_rates) == {FxRateKey(first, "USD", "CAD"), FxRateKey(last, "USD", "CAD")}
    assert provider.calls == [("USD", "CAD", last - RATE_LOOKBACK, last), ("USD", "CAD", first - RATE_LOOKBACK, first)]


@pytest.mark.parametrize("rate_date", [date(1, 1, 3), date(1899, 12, 31), date(2026, 6, 18), date(9999, 12, 31)])
async def test_converter_answers_a_date_no_rate_can_exist_for_as_unavailable_without_asking_the_provider(freeze_now, rate_date):
    """A stored date before the window or past the last rate converts to rate unavailable, never a server error"""
    freeze_now(date_window, datetime(2026, 6, 9, 23, 30, tzinfo=UTC))
    provider = FakeProvider({("USD", "CAD"): {date(2026, 6, 10): Decimal("1.375")}})
    converter = _converter(provider)

    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)

    assert converted is None
    assert provider.calls == []
    assert converter.get_status() == FxStatus(state="incomplete", missing_pairs=[FxRateIssue(base="USD", quote="CAD")])


@pytest.mark.parametrize("rate_date", [date(1900, 1, 1), date(2026, 6, 17)])
async def test_converter_asks_for_a_date_on_each_edge_of_the_dates_a_rate_can_exist_for(freeze_now, rate_date):
    """The first day of the window, and a week after the furthest-ahead today, are looked up and converted"""
    freeze_now(date_window, datetime(2026, 6, 9, 23, 30, tzinfo=UTC))
    provider = FakeProvider({("USD", "CAD"): {rate_date: Decimal("1.5")}})
    converter = _converter(provider)

    converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=rate_date)

    assert converted == 15_00
    assert len(provider.calls) == 1


def test_convert_minor_units_handles_currency_exponents_and_rounding():
    """Minor-unit conversion respects source and target currency exponents."""
    assert convert_minor_units(123, rate=Decimal("0.0091"), base_exponent=0, quote_exponent=2) == 112


async def test_frankfurter_provider_uses_configured_url_for_rate_range():
    """FrankfurterProvider calls the configured filtered time-series endpoint."""
    seen_url = None

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal seen_url
        seen_url = request.url
        return httpx.Response(200, json=_series(("2026-05-29", 1.37), ("2026-05-30", 1.375)))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        rates = await FrankfurterProvider(url="https://fx.example.test/v2/", client=client).get_rates(
            "usd",
            "cad",
            date(2026, 5, 29),
            date(2026, 5, 30),
        )

    assert rates == {
        date(2026, 5, 29): Decimal("1.37"),
        date(2026, 5, 30): Decimal("1.375"),
    }
    assert seen_url is not None
    assert seen_url.scheme == "https"
    assert seen_url.host == "fx.example.test"
    assert seen_url.path == "/v2/rates"
    assert seen_url.params["base"] == "USD"
    assert seen_url.params["quotes"] == "CAD"
    assert seen_url.params["from"] == "2026-05-29"
    assert seen_url.params["to"] == "2026-05-30"


async def test_frankfurter_provider_retries_rate_range_failure(monkeypatch):
    """FrankfurterProvider retries failed range lookups before returning successful rates"""
    calls = 0
    sleep_calls: list[float] = []

    async def fake_sleep(delay: float) -> None:
        """Record retry delays without waiting"""
        sleep_calls.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            return httpx.Response(503)
        return httpx.Response(200, json=_series(("2026-05-29", 1.37), ("2026-05-30", 1.375)))

    monkeypatch.setattr("app.services.fx.frankfurter_provider.asyncio.sleep", fake_sleep)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        rates = await FrankfurterProvider(url="https://fx.example.test/v2/", client=client).get_rates(
            "USD",
            "CAD",
            date(2026, 5, 29),
            date(2026, 5, 30),
        )

    assert rates == {
        date(2026, 5, 29): Decimal("1.37"),
        date(2026, 5, 30): Decimal("1.375"),
    }
    assert calls == 3
    assert sleep_calls == [
        DEFAULT_FX_PROVIDER_RETRY_DELAY_SECONDS,
        DEFAULT_FX_PROVIDER_RETRY_DELAY_SECONDS,
    ]


async def test_frankfurter_provider_surfaces_final_lookup_error_after_three_attempts(monkeypatch):
    """FrankfurterProvider surfaces the existing FX error after all retry attempts fail"""
    calls = 0
    sleep_calls: list[float] = []

    async def fake_sleep(delay: float) -> None:
        """Record retry delays without waiting"""
        sleep_calls.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(503)

    monkeypatch.setattr("app.services.fx.frankfurter_provider.asyncio.sleep", fake_sleep)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FxProviderUnavailableError):
            await FrankfurterProvider(url="https://fx.example.test/v2/", client=client).get_rates(
                "USD",
                "CAD",
                date(2026, 5, 29),
                date(2026, 5, 30),
            )

    assert calls == 3
    assert sleep_calls == [
        DEFAULT_FX_PROVIDER_RETRY_DELAY_SECONDS,
        DEFAULT_FX_PROVIDER_RETRY_DELAY_SECONDS,
    ]


async def test_frankfurter_provider_rejects_invalid_payload():
    """FrankfurterProvider does not accept malformed rate payloads."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[{"date": "2026-05-30", "base": "EUR", "quote": "CAD", "rate": 1.375}])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FxRateResponseError):
            await FrankfurterProvider(client=client, retry_delay_seconds=0).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))


async def test_frankfurter_provider_rejects_invalid_rate():
    """FrankfurterProvider requires a finite positive rate."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_series(("2026-05-30", 0)))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FxRateResponseError):
            await FrankfurterProvider(client=client, retry_delay_seconds=0).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))


_SERIES_ITEM = {"date": "2026-05-30", "base": "USD", "quote": "CAD", "rate": 1.375}


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(b"<html><body>Bad gateway</body></html>", id="html"),
        pytest.param(b"", id="empty"),
        pytest.param(b"\xff\xfe\x00", id="not-text"),
        pytest.param(b"[" * 200_000, id="deeply-nested"),
        pytest.param(b'{"rates": []}', id="not-a-list"),
        pytest.param(b"[1]", id="record-not-an-object"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "quote": "EUR"}]).encode(), id="wrong-pair"),
        pytest.param(json.dumps([{"date": "2026-05-30", "base": "USD", "quote": "CAD"}]).encode(), id="missing-rate"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "date": "someday"}]).encode(), id="bad-date"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": "1E+999999"}]).encode(), id="quoted-huge-exponent"),
        pytest.param(b'[{"date": "2026-05-30", "base": "USD", "quote": "CAD", "rate": 1e300}]', id="huge-number"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": 0}]).encode(), id="zero"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": -1.5}]).encode(), id="negative"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": "cheap"}]).encode(), id="text"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": 0.0000000001}]).encode(), id="below-plausible-range"),
        pytest.param(json.dumps([{**_SERIES_ITEM, "rate": 1000000001}]).encode(), id="above-plausible-range"),
    ],
)
async def test_frankfurter_provider_treats_any_malformed_reply_as_final_without_a_retry(body):
    """A reply that cannot be read, or holds no rate a pair could have, is refused after one request"""
    requests = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal requests
        requests += 1
        return httpx.Response(200, content=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FxRateResponseError):
            await FrankfurterProvider(client=client, retry_delay_seconds=0).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    assert requests == 1


@pytest.mark.parametrize("rate", [0.000000001, 0.0000001, 1.375, 1000000, 1000000000])
async def test_frankfurter_provider_takes_a_rate_at_each_edge_of_the_plausible_range(rate):
    """A rate from 0.000000001 to 1,000,000,000 is read as sent, including a cross rate near 0.000001 or 1,000,000"""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[{**_SERIES_ITEM, "rate": rate}])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        rates = await FrankfurterProvider(client=client).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    assert rates == {date(2026, 5, 30): Decimal(str(rate))}


async def test_converter_reports_a_malformed_reply_as_unavailable_and_converts_nothing():
    """A conversion whose rate reply is unreadable is reported as the rate being unavailable"""
    requests = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal requests
        requests += 1
        return httpx.Response(200, content=b"<html>maintenance</html>")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        converter = FxConverter(provider=FrankfurterProvider(client=client, retry_delay_seconds=0), currency_exponents={"USD": 2, "CAD": 2})
        converted = await converter.convert_minor_units(10_00, base="USD", quote="CAD", rate_date=date(2026, 5, 30))

    assert converted is None
    assert requests == 1
    assert converter.get_status() == FxStatus(state="unavailable", missing_pairs=[FxRateIssue(base="USD", quote="CAD")])


async def test_frankfurter_provider_asks_once_for_an_unknown_pair():
    """An unknown currency is a final answer, so one bad pair costs one request, not three"""
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(422, json={"status": 422, "message": "invalid currency: ABC"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = FrankfurterProvider(url="https://fx.example.test/v2/", client=client, retry_delay_seconds=0)
        with pytest.raises(FxRateNotFoundError):
            await provider.get_rates("ABC", "CAD", date(2026, 5, 29), date(2026, 5, 30))

    assert calls == 1


@pytest.mark.parametrize("status_code", [400, 403, 422])
async def test_frankfurter_provider_tells_a_rejected_request_from_a_missing_rate(status_code):
    """Only a 404 is the provider saying it has no rate. Any other client error is a rejection

    Callers still read a rejection as a missing rate, since it is a kind of one, but the cache must
    not keep it as the provider's answer, because a changed API or a refused request says nothing
    about the rate
    """

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, json={"message": "rejected"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = FrankfurterProvider(url="https://fx.example.test/v2/", client=client, retry_delay_seconds=0)
        with pytest.raises(FxRateRejectedError):
            await provider.get_rates("USD", "CAD", date(2026, 5, 29), date(2026, 5, 30))


async def test_frankfurter_provider_reports_a_404_as_a_plain_missing_rate():
    """A 404 raises the missing-rate error itself, not the rejection that subclasses it"""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = FrankfurterProvider(url="https://fx.example.test/v2/", client=client, retry_delay_seconds=0)
        with pytest.raises(FxRateNotFoundError) as raised:
            await provider.get_rates("USD", "CAD", date(2026, 5, 29), date(2026, 5, 30))

    assert type(raised.value) is FxRateNotFoundError


async def test_frankfurter_provider_treats_rate_limiting_as_unavailable():
    """A rate-limited lookup is retried and then reported unavailable, never as a missing rate"""
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(429)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FxProviderUnavailableError):
            await FrankfurterProvider(client=client, retry_delay_seconds=0).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    assert calls == 3


async def test_frankfurter_provider_stops_retrying_once_the_request_budget_is_spent(monkeypatch):
    """Attempts and pauses draw on the request's budget, and each attempt may only take what is left"""
    clock = 0.0
    attempt_timeouts: list[float] = []

    def fake_monotonic() -> float:
        """Read the test's clock"""
        return clock

    async def fake_sleep(delay: float) -> None:
        """Pause without waiting"""

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal clock
        attempt_timeouts.append(request.extensions["timeout"]["read"])
        clock += 2.0
        return httpx.Response(503)

    monkeypatch.setattr("app.services.fx.frankfurter_provider.monotonic", fake_monotonic)
    monkeypatch.setattr("app.services.fx.frankfurter_provider.asyncio.sleep", fake_sleep)
    budget = FxLookupBudget(seconds=5.0)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with use_lookup_budget(budget), pytest.raises(FxProviderUnavailableError):
            await FrankfurterProvider(client=client).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    # 2 s, a 0.5 s pause, then 2 s of the 2.5 s left, leaving no room for another pause and try
    assert attempt_timeouts == [5.0, 2.5]
    assert budget.spent == 4.5


async def test_frankfurter_provider_makes_no_request_once_the_budget_is_spent():
    """A lookup after the request's budget is spent fails as unavailable without calling the provider"""
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=_series(("2026-05-30", 1.375)))

    budget = FxLookupBudget()
    budget.charge(budget.seconds)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with use_lookup_budget(budget), pytest.raises(FxProviderUnavailableError):
            await FrankfurterProvider(client=client).get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    assert calls == 0


async def test_frankfurter_provider_builds_no_client_once_the_budget_is_spent(monkeypatch):
    """A request with hundreds of lookups left after its budget is spent does not build an HTTP client for each"""
    built = []
    monkeypatch.setattr("app.services.fx.frankfurter_provider.build_http_client", lambda **options: built.append(options))
    budget = FxLookupBudget()
    budget.charge(budget.seconds)

    with use_lookup_budget(budget), pytest.raises(FxProviderUnavailableError):
        await FrankfurterProvider().get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))

    assert built == []


async def test_frankfurter_provider_gives_up_on_an_answer_slower_than_the_attempt_deadline():
    """An answer still arriving when the attempt's time is up fails as unavailable rather than arriving late"""

    async def handler(request: httpx.Request) -> httpx.Response:
        # The mock transport ignores httpx's own timeouts, as a slowly trickling answer can
        await asyncio.sleep(0.5)
        return httpx.Response(200, json=_series(("2026-05-30", 1.375)))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = FrankfurterProvider(client=client, timeout=0.05, retry_attempts=1)
        with pytest.raises(FxProviderUnavailableError):
            await provider.get_rates("USD", "CAD", date(2026, 5, 30), date(2026, 5, 30))
