"""Answers the app's exchange rate lookups from rates saved when the demo was built

The build saves the rate provider's published rates of every currency the app knows, against the
euro, for each day the demo's data spans. A lookup for any pair is worked out from those, so the
dashboard converts as it does on a real install and nothing leaves the page. A day the provider
published nothing for, such as a weekend, has no rate here either, as with the provider
"""

import json
from datetime import date
from decimal import Decimal

from app.services.fx.frankfurter_provider import FrankfurterProvider

# The currency every saved rate is against
_BASE = "EUR"


class _SavedRates:
    """The saved rates, by currency and then by day"""

    def __init__(self, saved: dict) -> None:
        days = [date.fromisoformat(day) for day in saved["dates"]]
        self.by_currency: dict[str, dict[date, Decimal]] = {
            currency: {day: Decimal(str(rate)) for day, rate in zip(days, rates, strict=True) if rate is not None}
            for currency, rates in saved["rates"].items()
        }
        self.days = days

    def rate(self, currency: str, day: date) -> Decimal | None:
        """How many of a currency one euro bought on a day"""
        if currency == _BASE:
            return Decimal(1)
        return self.by_currency.get(currency, {}).get(day)


def install(path: str) -> None:
    """Answer every rate lookup from the rates saved at the given path"""
    with open(path, encoding="utf-8") as file:
        rates = _SavedRates(json.load(file))

    async def get_rates(self, base: str, quote: str, start_date: date, end_date: date) -> dict[date, Decimal]:
        found = {}
        for day in rates.days:
            if not start_date <= day <= end_date:
                continue
            base_rate = rates.rate(base.upper(), day)
            quote_rate = rates.rate(quote.upper(), day)
            if base_rate and quote_rate:
                found[day] = quote_rate / base_rate
        return found

    FrankfurterProvider.get_rates = get_rates
