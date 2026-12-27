"""Limits how long a request's statement waits for a lock, and answers one the database cancelled"""

import logging

from fastapi import Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.request_hook import route_template

logger = logging.getLogger(__name__)

# What PostgreSQL reports for a statement it cancelled, here because it ran past the app role's
# statement timeout
_QUERY_CANCELED_SQLSTATE = "57014"

# What PostgreSQL reports for a statement that gave up waiting for a lock
LOCK_NOT_AVAILABLE_SQLSTATE = "55P03"

# The most a create waits for one lock. An import that is saving holds the names it adds, the count of budgets and the
# change marker of the user until it ends, and a create waiting that long would keep its database connection
_BRIEF_LOCK_WAIT = "2s"

# The wording the app's screens show when the server takes too long, so both limits read the same
STATEMENT_TIMEOUT_DETAIL = "Oops, the server took too long to answer. Please try again"


async def limit_lock_waits(db: AsyncSession) -> None:
    """Give up on any lock this transaction waits more than two seconds for, answering the request with 503

    Args:
        db: The request's session. The limit ends with its current transaction
    """
    await db.execute(text(f"SET LOCAL lock_timeout = '{_BRIEF_LOCK_WAIT}'"))


def is_statement_timeout(exc: DBAPIError) -> bool:
    """Whether the database cancelled the statement for running too long"""
    return getattr(exc.orig, "sqlstate", None) == _QUERY_CANCELED_SQLSTATE


def _is_lock_timeout(exc: DBAPIError) -> bool:
    """Whether the statement gave up waiting for a lock another transaction holds"""
    return getattr(exc.orig, "sqlstate", None) == LOCK_NOT_AVAILABLE_SQLSTATE


async def handle_statement_timeout(request: Request, exc: DBAPIError) -> JSONResponse:
    """Answer 503 with a readable reason for a statement that took too long, and leave any other database error a server fault

    Raises:
        DBAPIError: The error is neither a cancelled statement nor a lock waited out
    """
    if is_statement_timeout(exc):
        limit = "statement timeout"
    elif _is_lock_timeout(exc):
        limit = "lock timeout"
    else:
        raise exc

    # The database rolled the transaction back and released its locks. Which statement ran too long is
    # what a slow query needs to be found. The route is named by its template, and the parameters
    # stay out of the log, so no value of the user's is written
    logger.warning("A statement for %s %s ran past the %s: %s", request.method, route_template(request.scope), limit, exc.statement)
    return JSONResponse(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, content={"detail": STATEMENT_TIMEOUT_DETAIL})
