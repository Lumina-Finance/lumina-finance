"""Argon2id hashing for secrets that warrant slow-hash protection at rest"""

import os

import anyio
import argon2

# Lighter parameters under tests keep the suite fast without changing the algorithm
_HASHER = (
    argon2.PasswordHasher(time_cost=1, memory_cost=8, parallelism=1, hash_len=8, salt_len=8)
    if os.getenv("TESTING")
    else argon2.PasswordHasher()
)

# Each Argon2 run holds 64 MiB, and every sign-in attempt costs one, so a burst of them could run the
# server out of memory. Two at once measured about 141 MiB of peak memory and 22 hashes a second with
# argon2-cffi 25.1.0's defaults, room for a small server beside its database and more sign-ins than one
# household makes
MAX_CONCURRENT_HASHES = 2

# Shared by every hash and check in the process. A caller past the limit waits on the event loop, so a
# burst holds none of the worker threads other requests share
_HASH_LIMITER = anyio.CapacityLimiter(MAX_CONCURRENT_HASHES)


async def hash_secret(value: str) -> str:
    """Return an argon2id hash for a secret stored at rest

    Args:
        value: Plaintext secret to hash

    Returns:
        Argon2id hash string for database storage
    """
    return await anyio.to_thread.run_sync(_HASHER.hash, value, limiter=_HASH_LIMITER)


def _is_match(value: str, secret_hash: str) -> bool:
    """Verify in a worker thread, reading a mismatch as a plain no"""
    try:
        return _HASHER.verify(secret_hash, value)
    except argon2.exceptions.VerifyMismatchError:
        return False


async def is_secret_valid(value: str, secret_hash: str) -> bool:
    """Return whether a plaintext secret matches a stored argon2id hash

    Args:
        value: Plaintext secret to verify
        secret_hash: Stored argon2id hash

    Returns:
        Whether the secret matches the stored hash
    """
    return await anyio.to_thread.run_sync(_is_match, value, secret_hash, limiter=_HASH_LIMITER)


async def hash_dummy_secret_for_timing() -> None:
    """Run one hash, waiting its turn like a real one, to even out the timing when no stored hash exists to compare"""
    await hash_secret("dummy-secret")
