"""How many of one user's requests may use the database at once"""

import asyncio
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import request_turns
from app.config.database import DB_POOL_MAX_OVERFLOW, DB_POOL_SIZE
from app.database import create_serving_engine, open_request_session
from app.request_turns import RequestTurn, share_of_connections, take_request_turn
from app.statement_timeout import STATEMENT_TIMEOUT_DETAIL
from tests.conftest import ScopedSession, scoped_engine

# How long a turn that should come free at once may take before the test fails
_PROMPT_SECONDS = 5

# Kept before the tests set it to 1
_SHARE_AS_SHIPPED = request_turns.MAX_REQUESTS_PER_USER


@pytest.fixture(autouse=True)
def one_turn_each(monkeypatch):
    """Let each user hold a single turn"""
    monkeypatch.setattr(request_turns, "MAX_REQUESTS_PER_USER", 1)


async def _take(user_id: uuid.UUID) -> RequestTurn:
    """Take a turn that is expected to be free"""
    turn = RequestTurn()
    async with asyncio.timeout(_PROMPT_SECONDS):
        await turn.take(user_id)
    return turn


async def test_a_request_past_the_users_turns_is_answered_503_and_another_users_is_not(monkeypatch):
    """The wait ends with the sentence a slow server gives, and nobody else waits meanwhile"""
    monkeypatch.setattr(request_turns, "DB_POOL_TIMEOUT_SECONDS", 0.05)
    user_id = uuid.uuid4()
    held = await _take(user_id)

    turned_away = RequestTurn()
    with pytest.raises(HTTPException) as refused:
        await turned_away.take(user_id)

    assert (refused.value.status_code, refused.value.detail) == (503, STATEMENT_TIMEOUT_DETAIL)
    await _take(uuid.uuid4())

    # Ending a request that never got a turn gives none back
    turned_away.end()
    with pytest.raises(HTTPException):
        await RequestTurn().take(user_id)
    held.end()
    await _take(user_id)


async def test_a_waiting_request_that_is_cancelled_takes_no_turn_and_gives_none_back(monkeypatch):
    """A person who closes the page while their request waits leaves the turn to their next one"""
    monkeypatch.setattr(request_turns, "DB_POOL_TIMEOUT_SECONDS", 0.05)
    user_id = uuid.uuid4()
    held = await _take(user_id)
    cancelled = RequestTurn()
    waiting = asyncio.create_task(cancelled.take(user_id))
    await asyncio.sleep(0)

    waiting.cancel()
    await asyncio.gather(waiting, return_exceptions=True)
    cancelled.end()
    with pytest.raises(HTTPException):
        await RequestTurn().take(user_id)
    held.end()

    await _take(user_id)


async def test_a_request_that_fails_gives_back_its_connection_and_then_its_turn(monkeypatch):
    """The turn ends however the request does, once the connection is free for whoever takes the turn next"""
    engine = create_serving_engine(scoped_engine.url.render_as_string(hide_password=False))
    connections_out_at_end = []
    end_turn = RequestTurn.end

    def end_and_count(turn: RequestTurn) -> None:
        connections_out_at_end.append(engine.sync_engine.pool.checkedout())
        end_turn(turn)

    monkeypatch.setattr(RequestTurn, "end", end_and_count)
    user_id = uuid.uuid4()
    try:
        with pytest.raises(RuntimeError, match="the route failed"):
            async with open_request_session(async_sessionmaker(engine)) as session:
                await take_request_turn(session, user_id)
                await session.execute(text("SELECT 1"))
                raise RuntimeError("the route failed")
    finally:
        await engine.dispose()

    assert connections_out_at_end == [0]
    await _take(user_id)


async def test_a_session_of_no_request_never_waits_for_a_turn():
    """Work with no request attached carries no turn, so it runs while the user's requests hold them all"""
    user_id = uuid.uuid4()
    await _take(user_id)

    async with asyncio.timeout(_PROMPT_SECONDS), ScopedSession() as session:
        await take_request_turn(session, user_id)


async def test_a_request_checked_twice_takes_one_turn():
    """A second sign-in check of one request finds the turn already taken, and its end gives that one back"""
    user_id = uuid.uuid4()
    turn = await _take(user_id)

    async with asyncio.timeout(_PROMPT_SECONDS):
        await turn.take(user_id)
    turn.end()

    await _take(user_id)


@pytest.mark.parametrize(("connections", "share"), [(15, 7), (2, 1), (1, 1)])
def test_one_user_may_hold_half_of_the_connections_and_never_none(connections, share):
    """The share leaves at least as many connections for everyone else, unless the server has a single one"""
    assert share_of_connections(connections) == share


def test_the_share_counts_every_connection_a_server_may_open():
    """The connections opened only when the server is busy count too"""
    assert _SHARE_AS_SHIPPED == share_of_connections(DB_POOL_SIZE + DB_POOL_MAX_OVERFLOW)
