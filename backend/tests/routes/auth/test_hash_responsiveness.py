"""Authentication hashing must leave the event loop and the database's connections available for other requests"""

import asyncio
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import event

from app.services.auth import secret_hashing
from app.services.auth.tokens import SignupConfirmationClaims, create_signup_confirmation_token
from tests.conftest import scoped_engine
from tests.routes.support import SIGNUP_PAYLOAD, HeldHasher, _create_user, _seed_currency, wait_for_held_hashes

# More sign-ins than the 15 connections the serving engine's pool holds by default
_BURST_SIZE = 20


@contextmanager
def _counting_held_connections() -> Iterator[SimpleNamespace]:
    """Count the connections requests hold while the block runs

    The test engine opens a connection for each checkout and closes it at checkin, so the difference
    is what the requests hold, whatever pool the serving engine would use
    """
    counter = SimpleNamespace(held=0)

    def taken(*_) -> None:
        counter.held += 1

    def returned(*_) -> None:
        counter.held -= 1

    pool = scoped_engine.sync_engine.pool
    event.listen(pool, "checkout", taken)
    event.listen(pool, "checkin", returned)
    try:
        yield counter
    finally:
        event.remove(pool, "checkout", taken)
        event.remove(pool, "checkin", returned)


@pytest.mark.parametrize(
    ("path", "existing_user", "expected_status"),
    [("/auth/signup/confirm", False, 201), ("/auth/login", True, 200), ("/auth/login", False, 401)],
    ids=["sign-up", "sign-in", "unknown-email"],
)
async def test_currency_request_completes_while_auth_hash_is_pending(client, monkeypatch, path, existing_user, expected_status):
    """Hold real password work in its worker, holding no database connection, and complete a separate request before releasing it"""
    if existing_user:
        await _create_user(client)
    else:
        await _seed_currency()
    hasher = HeldHasher(secret_hashing._HASHER)
    monkeypatch.setattr(secret_hashing, "_HASHER", hasher)

    if path == "/auth/signup/confirm":
        token = create_signup_confirmation_token(
            SignupConfirmationClaims(
                SIGNUP_PAYLOAD["email"], SIGNUP_PAYLOAD["first_name"], None, SIGNUP_PAYLOAD["tz"], SIGNUP_PAYLOAD["base_currency"]
            )
        )
        payload = {"token": token, "new_password": SIGNUP_PAYLOAD["password"]}
    else:
        payload = {"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]}
    with _counting_held_connections() as connections:
        request = asyncio.create_task(client.post(path, json=payload))
        try:
            await wait_for_held_hashes(hasher, running=1, waiting=0)
            assert connections.held == 0, "a request running its hash holds a database connection"
            response = await client.get("/currencies")
            assert response.status_code == 200
            assert not request.done(), "Authentication completed before its password worker was released"
        finally:
            hasher.release()
            response = await request

    assert threading.get_ident() not in hasher.threads, "Password work blocked the event-loop thread"
    assert response.status_code == expected_status


async def test_sign_ins_waiting_for_their_hash_hold_no_database_connection(client, monkeypatch):
    """Twenty sign-ins at once, more than the database pool holds, wait for their hash with no connection taken and all answer as usual"""
    await _create_user(client)
    client.cookies.clear()
    hasher = HeldHasher(secret_hashing._HASHER)
    monkeypatch.setattr(secret_hashing, "_HASHER", hasher)

    # One account signing in with its password, and strangers trying addresses no account has, as a burst would mix them
    payloads = [{"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]}]
    payloads += [{"email": f"nobody{n}@example.com", "password": "wrong-password"} for n in range(_BURST_SIZE - 1)]
    with _counting_held_connections() as connections:
        requests = [asyncio.create_task(client.post("/auth/login", json=payload)) for payload in payloads]
        try:
            limit = secret_hashing.MAX_CONCURRENT_HASHES
            await wait_for_held_hashes(hasher, running=limit, waiting=_BURST_SIZE - limit)
            assert connections.held == 0, "a sign-in waiting for or running its hash holds a database connection"
        finally:
            hasher.release()
            responses = await asyncio.gather(*requests)

    assert sorted(response.status_code for response in responses) == [200] + [401] * (_BURST_SIZE - 1)
