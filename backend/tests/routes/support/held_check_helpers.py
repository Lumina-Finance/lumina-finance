"""Holding an authentication check until a whole burst of requests has made its claim"""

import asyncio
import inspect
import threading
from collections.abc import Callable, Coroutine
from typing import Any

from app.services.auth import secret_hashing

# Long enough for a loaded test host to start every request, short enough to fail a stuck test loudly
_HOLD_TIMEOUT_SECONDS = 20


class HeldCheck:
    """Stands in for a password or second-factor check, counting its calls and parking them until released

    A check that is not meant to be held, chosen by `holds`, runs at once. Both a blocking check, which
    runs in a worker thread, and a coroutine function are supported
    """

    def __init__(self, original: Callable, holds: Callable[..., bool] = lambda *args: True) -> None:
        """Wrap the check, holding only the calls `holds` accepts"""
        self._original = original
        self._holds = holds
        self.calls = 0
        self._count_lock = threading.Lock()
        self._released = threading.Event()
        self._async_released = asyncio.Event()

    def _count(self) -> None:
        """Record one call"""
        with self._count_lock:
            self.calls += 1

    def release(self) -> None:
        """Let every parked call carry on"""
        self._released.set()
        self._async_released.set()

    def __call__(self, *args: Any) -> Any:
        """Run the original check, parking it first when it is a held one"""
        if inspect.iscoroutinefunction(self._original):
            return self._run_async(*args)
        self._count()
        if self._holds(*args):
            assert self._released.wait(timeout=_HOLD_TIMEOUT_SECONDS), "Held check was not released"
        return self._original(*args)

    async def _run_async(self, *args: Any) -> Any:
        """Run an original coroutine function, parking it first when it is a held one"""
        self._count()
        if self._holds(*args):
            async with asyncio.timeout(_HOLD_TIMEOUT_SECONDS):
                await self._async_released.wait()
        return await self._original(*args)


async def start_burst(requests: list[Coroutine], held: HeldCheck) -> list[asyncio.Task]:
    """Send every request at once and wait until each is parked in the check or answered

    Waiting for that settled state, rather than a pause, is what makes the count of checks exact: a
    request is counted either inside the check or as answered without one

    Args:
        requests: The requests to send in parallel
        held: The check that parks its callers

    Returns:
        The running requests, still parked
    """
    tasks = [asyncio.create_task(request) for request in requests]
    try:
        async with asyncio.timeout(_HOLD_TIMEOUT_SECONDS):
            while held.calls + sum(task.done() for task in tasks) < len(tasks):
                await asyncio.sleep(0.05)
    except BaseException:
        held.release()
        raise
    return tasks


async def finish_burst(tasks: list[asyncio.Task], held: HeldCheck) -> list:
    """Release the parked checks and return every response, in the order the requests were sent"""
    held.release()
    return await asyncio.gather(*tasks)


async def fire_burst(requests: list[Coroutine], held: HeldCheck) -> list:
    """Send a burst, let it settle, release it and return the responses"""
    return await finish_burst(await start_burst(requests, held), held)


class HeldHasher:
    """Stands in for the Argon2 hasher, parking every hash and check in its worker thread until released

    The stand-in counts how many run at once and records the threads they ran on, and once released
    runs the real hasher, so a test sees the limit on concurrent hashes and still gets real answers
    """

    def __init__(self, real: Any) -> None:
        """Wrap the real hasher"""
        self._real = real
        self._lock = threading.Lock()
        self._released = threading.Event()
        self.running = 0
        self.peak = 0
        self.threads: set[int] = set()

    def release(self) -> None:
        """Let every parked hash and check carry on, and any later one run at once"""
        self._released.set()

    def _run_held(self, work: Callable[[], Any]) -> Any:
        """Park until released, then run the real work"""
        with self._lock:
            self.running += 1
            self.peak = max(self.peak, self.running)
            self.threads.add(threading.get_ident())
        try:
            assert self._released.wait(timeout=_HOLD_TIMEOUT_SECONDS), "Held hash was not released"
            return work()
        finally:
            with self._lock:
                self.running -= 1

    def hash(self, value: str) -> str:
        """Hash once released"""
        return self._run_held(lambda: self._real.hash(value))

    def verify(self, secret_hash: str, value: str) -> bool:
        """Verify once released"""
        return self._run_held(lambda: self._real.verify(secret_hash, value))


async def wait_for_held_hashes(hasher: HeldHasher, *, running: int, waiting: int) -> None:
    """Wait until exactly this many hashes are parked in the hasher and this many wait for their turn, releasing them on failure"""
    try:
        async with asyncio.timeout(_HOLD_TIMEOUT_SECONDS):
            while (hasher.running, secret_hashing._HASH_LIMITER.statistics().tasks_waiting) != (running, waiting):
                await asyncio.sleep(0.01)
    except BaseException:
        hasher.release()
        raise
