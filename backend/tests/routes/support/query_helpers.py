"""Recording the statements a request runs, for lists held to a fixed number of queries and writes that mark the cache last"""

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import event

from app.db.rls.functions import MARK_ACCOUNTS_CHANGED, MARK_BASE_BUDGETS_CHANGED
from tests.conftest import scoped_engine

_WRITES = ("INSERT", "UPDATE", "DELETE")

# The functions that mark records changed are called with a SELECT
_MARKS = (f"SELECT {MARK_ACCOUNTS_CHANGED}(", f"SELECT {MARK_BASE_BUDGETS_CHANGED}(")


@contextmanager
def _recorded_statements() -> Iterator[list[str]]:
    """Record the text of every statement the routes run while the block does, leaving parameters and results alone"""
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        """Keep each statement's text"""
        statements.append(statement.lstrip())

    event.listen(scoped_engine.sync_engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(scoped_engine.sync_engine, "before_cursor_execute", record)


def _writes(statements: list[str]) -> list[str]:
    """Return the statements that insert, update or delete rows, or mark records changed, in the order they ran"""
    return [statement for statement in statements if statement.upper().startswith(_WRITES) or statement.startswith(_MARKS)]


def _marks_accounts_last(statements: list[str]) -> bool:
    """Return whether the last write told the accounts' owner, and everyone they are shared with, of the change"""
    return _writes(statements)[-1].startswith(f"SELECT {MARK_ACCOUNTS_CHANGED}(")


async def _get_with_selects(client, path: str, headers, **params) -> tuple[list | dict, list[str]]:
    """Read a path through the route, returning its body with the SELECT statements the request ran

    A SELECT opening with a common table expression starts with WITH, so it counts too
    """
    with _recorded_statements() as statements:
        response = await client.get(path, params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json(), [statement for statement in statements if statement.upper().startswith(("SELECT", "WITH"))]
