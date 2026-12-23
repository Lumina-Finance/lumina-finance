"""Refuses a request that carries a NUL character before any route or database call sees it

PostgreSQL text cannot hold a NUL, so one that reaches a query fails there as a server error. A
request carries one only by mistake or on purpose, and it is the same refusal wherever it sits, so
the check runs once for every route instead of in each schema
"""

import json
from collections.abc import Iterator
from typing import Any

from fastapi import Request
from fastapi.exceptions import RequestValidationError

NULL_CHARACTER = "\x00"
NULL_CHARACTER_REFUSAL = "Must not contain a null character"

# How a JSON body spells one: the escape in a UTF-8 body, and a NUL byte in every character of a UTF-16
# or UTF-32 body, an encoding the JSON parser also reads. FastAPI has refused a UTF-8 body holding a raw
# NUL byte already. A body with neither is never parsed here, so the large bodies of an import are not
_JSON_NULL_ESCAPE = b"\\u0000"
_JSON_NULL_BYTE = b"\x00"


def _entries(value: dict | list) -> Iterator[tuple[str | int, Any]]:
    """Return what an object or a list holds, each value after its key or position"""
    return iter(value.items()) if isinstance(value, dict) else enumerate(value)


def _find_in_json(parsed: Any) -> tuple[str | int, ...] | None:
    """Return where a parsed JSON body first holds a NUL, in an object's key or in a text

    This runs before authentication, so its work grows with the size of the body and never with how
    deep the body nests: one location is kept for the whole search, and the search never calls itself

    Args:
        parsed: The parsed JSON body to search

    Returns:
        The keys and positions leading to the text with a NUL, or to the object with one in a key.
        None when the body holds none
    """
    # The body is searched as the only item of a list, so a body that is itself a text needs no case
    # of its own. That list's position is left out of the answer
    location: list[str | int] = []
    levels = [_entries([parsed])]
    while levels:
        entry = next(levels[-1], None)
        if entry is None:
            levels.pop()
            if location:
                location.pop()
            continue

        key, item = entry
        if isinstance(key, str) and NULL_CHARACTER in key:
            return tuple(location[1:])
        if isinstance(item, str):
            if NULL_CHARACTER in item:
                return (*location, key)[1:]
        elif isinstance(item, dict | list):
            location.append(key)
            levels.append(_entries(item))
    return None


async def _find_in_body(request: Request) -> tuple[str | int, ...] | None:
    """Return where a JSON body holds a NUL, or None when it holds none

    A route that takes no body is left unread, since reading one is what a route without a body
    leaves to the server's own limits. The content type is not consulted, since FastAPI reads any
    JSON type, such as merge-patch+json in any case. A body that is not JSON fails to parse here and
    is left to the route

    Args:
        request: The request being checked

    Returns:
        The location of the first text with a NUL, relative to the body
    """
    route = request.scope.get("route")
    if getattr(route, "body_field", None) is None:
        return None
    raw = await request.body()
    if _JSON_NULL_ESCAPE not in raw and _JSON_NULL_BYTE not in raw:
        return None
    try:
        parsed = json.loads(raw)
    except ValueError, RecursionError:
        # Text that is not JSON, or nested past what the parser can follow, is left to the route
        return None
    return _find_in_json(parsed)


async def refuse_null_characters(request: Request) -> None:
    """Refuse a request with a NUL character in its path, query string or JSON body

    The refusal names the field and never repeats what was sent. It runs ahead of the route's other
    dependencies, so a refused request reaches neither authentication nor the database

    Args:
        request: The request being checked

    Raises:
        RequestValidationError: A path value, a query string or a text in the body holds a NUL
    """
    for name, value in request.path_params.items():
        if NULL_CHARACTER in str(value):
            raise _refusal(("path", name))
    for name, value in request.query_params.multi_items():
        if NULL_CHARACTER in name or NULL_CHARACTER in value:
            raise _refusal(("query", name))
    in_body = await _find_in_body(request)
    if in_body is not None:
        raise _refusal(("body", *in_body))


def _refusal(location: tuple[str | int, ...]) -> RequestValidationError:
    """Build the 422 for a NUL at a location, without the value that held it

    Args:
        location: Where the NUL sits, as the keys and positions leading to it

    Returns:
        The validation failure to raise
    """
    shown = tuple(part.replace(NULL_CHARACTER, "") if isinstance(part, str) else part for part in location)
    return RequestValidationError([{"type": "value_error", "loc": shown, "msg": NULL_CHARACTER_REFUSAL}])
