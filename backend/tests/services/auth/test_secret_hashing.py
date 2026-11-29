"""Every hash and check takes one of a fixed number of turns, so a burst of sign-ins cannot run the server out of memory"""

import asyncio
from itertools import cycle, islice

import anyio

from app.services.auth import secret_hashing
from tests.routes.support import HeldHasher, wait_for_held_hashes

# Calls past the limit. Each must wait for a turn
_EXTRA_CALLS = 3


async def test_hashes_past_the_limit_wait_their_turn_and_all_finish(monkeypatch):
    """Three calls more than the limit, of every kind, run the limit at a time, wait without a shared worker thread, and all answer"""
    real = secret_hashing._HASHER
    stored = real.hash("right-secret")
    hasher = HeldHasher(real)
    monkeypatch.setattr(secret_hashing, "_HASHER", hasher)
    limit = secret_hashing.MAX_CONCURRENT_HASHES

    kinds = (
        lambda: secret_hashing.hash_secret("new-secret"),
        lambda: secret_hashing.is_secret_valid("right-secret", stored),
        secret_hashing.hash_dummy_secret_for_timing,
    )
    calls = [asyncio.create_task(call()) for call in islice(cycle(kinds), limit + _EXTRA_CALLS)]
    try:
        await wait_for_held_hashes(hasher, running=limit, waiting=_EXTRA_CALLS)
        assert anyio.to_thread.current_default_thread_limiter().borrowed_tokens == 0, "a hash holds a worker thread other requests share"
    finally:
        hasher.release()
        results = await asyncio.gather(*calls)

    # The issue fixes the limit at two for every server, the most a small one holds in memory beside its database
    assert hasher.peak == 2
    hashes, checks, dummies = results[0::3], results[1::3], results[2::3]
    assert all(real.verify(new_hash, "new-secret") for new_hash in hashes), "each new hash matches its secret"
    assert checks == [True] * len(checks)
    assert dummies == [None] * len(dummies)
