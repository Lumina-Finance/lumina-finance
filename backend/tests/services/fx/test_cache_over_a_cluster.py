"""The exchange rate cache and the used currency pairs work over a cluster as they do over a single server

The stand-in cluster speaks the cluster protocol over two machines, so a read of several dates has to
reach both. What each does in full is checked against the single server in test_rate_cache.py and
test_rates_status.py, and here each is taken through one round trip
"""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from app.database import current_user_id_ctx
from app.services.fx import rate_cache
from app.services.fx.rate_cache import CachedFxRateProvider
from app.services.fx.used_pairs import get_used_pairs, record_used_pair
from tests.services.fx.fakes import FakeProvider

# The moment the cache believes it is, well after every date asked for, so each one is settled
_NOW = datetime(2026, 10, 20, 12, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def fixed_now(freeze_now):
    """Make the cache read the moment above as now"""
    freeze_now(rate_cache, _NOW)


async def test_rates_are_fetched_once_and_then_answered_from_the_cluster(published_cluster_valkey):
    """A range read twice asks the provider once, with every date kept for the next read

    The dates sit in different slots, so the second read goes to both machines
    """
    days = [date(2026, 3, 10) + timedelta(days=offset) for offset in range(30)]
    rates = {day: Decimal(f"1.{offset + 10}") for offset, day in enumerate(days)}
    provider = FakeProvider({("USD", "CAD"): rates})
    cached = CachedFxRateProvider(provider)

    first = await cached.get_rates("USD", "CAD", days[0], days[-1])
    second = await cached.get_rates("USD", "CAD", days[0], days[-1])

    assert first == rates
    assert second == rates
    assert len(provider.calls) == 1, "the second read was answered from the cluster"
    kept = await published_cluster_valkey.client.pttl(published_cluster_valkey.namespace + rate_cache._key("USD", "CAD", days[0]))
    assert kept > 0, "each rate is stored with a lifetime"


async def test_converted_pairs_are_recorded_and_read_back_for_the_user_over_the_cluster(published_cluster_valkey):
    """Each pair a user converts is kept in a scored set that another user does not see"""
    user_id = uuid4()
    token = current_user_id_ctx.set(user_id)
    try:
        await record_used_pair("USD", "CAD")
        await record_used_pair("EUR", "CAD")
        await record_used_pair("USD", "CAD")
    finally:
        current_user_id_ctx.reset(token)

    assert await get_used_pairs(user_id) == [("EUR", "CAD"), ("USD", "CAD")]
    assert await get_used_pairs(uuid4()) == []
