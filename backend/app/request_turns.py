"""Turns that keep one user's requests from holding every database connection at once"""

import asyncio
import uuid
from weakref import WeakValueDictionary

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import DB_POOL_MAX_OVERFLOW, DB_POOL_SIZE, DB_POOL_TIMEOUT_SECONDS
from app.statement_timeout import STATEMENT_TIMEOUT_DETAIL


def share_of_connections(connections: int) -> int:
    """Return how many of a server process's connections one user's requests may hold, half of them and at least one

    A page sends a handful of requests at once, and however many one user sends, the rest are left for
    everyone else
    """
    return max(1, connections // 2)


MAX_REQUESTS_PER_USER = share_of_connections(DB_POOL_SIZE + DB_POOL_MAX_OVERFLOW)

# Key of a session's info holding the request's turn
REQUEST_TURN_KEY = "request_turn"

# Each user's turns, dropped once no request of theirs holds or waits for one
_turns_by_user: WeakValueDictionary[uuid.UUID, asyncio.Semaphore] = WeakValueDictionary()


class RequestTurn:
    """One request's turn to use the database, taken once its user is known"""

    def __init__(self) -> None:
        """Start with no turn taken"""
        self._turns: asyncio.Semaphore | None = None

    async def take(self, user_id: uuid.UUID) -> None:
        """Wait for one of the user's turns, holding no database connection meanwhile

        Raises:
            HTTPException: Raised with 503 when none comes free within the time a request waits for a connection
        """
        if self._turns is not None:
            return

        turns = _turns_by_user.setdefault(user_id, asyncio.Semaphore(MAX_REQUESTS_PER_USER))
        try:
            async with asyncio.timeout(DB_POOL_TIMEOUT_SECONDS):
                await turns.acquire()
                self._turns = turns
        except TimeoutError:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=STATEMENT_TIMEOUT_DETAIL) from None

    def end(self) -> None:
        """Give the turn to the user's next waiting request. Does nothing when none was taken"""
        if self._turns is not None:
            self._turns.release()
            self._turns = None


async def take_request_turn(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Wait for the user's turn when the session belongs to a request. Other sessions carry no turn and never wait

    Args:
        db: The request's session, before its first query
        user_id: User the request's token was issued to

    Raises:
        HTTPException: Raised with 503 when no turn comes free in time
    """
    turn = db.info.get(REQUEST_TURN_KEY)
    if turn is not None:
        await turn.take(user_id)
