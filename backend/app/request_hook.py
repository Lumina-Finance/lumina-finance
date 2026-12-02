"""A place for code that watches every API request to plug in

Code registers an observer with observe_requests. Once a request is answered, the outermost layer
calls each observer with a RequestRecord. The record names the route by its full template, with the
prefix of every router the route is included through, so an observer has no reason to write the path.
The record's scope is the server's raw view of the request, with the path, query string and headers in it, so an
observer must pick fields from it and never write it whole
"""

import logging
import time
import weakref
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from fastapi.routing import iter_route_contexts

# Stands in for the route template of a path no route matches, so a scanner's guesses never reach an observer
UNMATCHED_ROUTE = "unmatched"

# Folded into one value, so a client choosing odd methods cannot grow what an observer keeps per method
OTHER_METHOD = "OTHER"
_STANDARD_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RequestRecord:
    """What an observer is told about an answered request

    Attributes:
        scope: ASGI scope of the request, for what the server adds to it, such as the client address.
            It holds the raw path, query string and headers, so never write it whole
        method: HTTP method, or OTHER outside the standard set
        route: Full template of the matched route, as a client calls it, or the unmatched placeholder
        status: Response status, 500 when an unhandled error ended the request
        duration_seconds: Time from the request reaching the outermost layer to the response ending
    """

    scope: Mapping[str, Any]
    method: str
    route: str
    status: int
    duration_seconds: float


RequestObserver = Callable[[RequestRecord], None]

_observers: list[RequestObserver] = []


def observe_requests(observer: RequestObserver) -> None:
    """Call the observer with the record of every request once it is answered

    Args:
        observer: Function taking the request's record. It runs on the request's own task, so it must
            return quickly, and an error it raises is logged and does not reach the request
    """
    _observers.append(observer)


@dataclass
class _RouteTable:
    """The full template of each route an app serves, read when the app had this many routes

    Attributes:
        route_count: Number of entries in the app's own route list when the table was read. Each router
            the app includes is one entry
        paths: Each route's full template by the route's identity. Routes compare by their fields and
            cannot be hashed, and the app's routers hold every route listed, so an identity stays
            its route's for as long as the app serves it
        unresolved: Identities of routes found in no table, so each is reported once per table
    """

    route_count: int
    paths: dict[int, str]
    unresolved: set[int] = field(default_factory=set)


# A router included in another router keeps only its own prefix in the route's path, since FastAPI adds
# the outer prefixes as it matches. The full template is read once from the app's own route contexts.
# Keyed by the app itself, so one app's table is never read for another app's route
_ROUTE_TABLES: weakref.WeakKeyDictionary[Any, _RouteTable] = weakref.WeakKeyDictionary()


def _read_route_table(app) -> _RouteTable:
    """Read the full template of every route the app serves"""
    routes = app.routes
    paths = {id(context.original_route): context.path for context in iter_route_contexts(routes) if context.path}
    return _RouteTable(route_count=len(routes), paths=paths)


def _full_template(app, route) -> str | None:
    """Return the route's full template as the app serves it, or None when the app does not list the route

    The table is read again once the app's own route list changes length, such as after a router is
    included or a route is added to the app, and never again for a route that stays unlisted. A route
    added to a router the app already includes changes no length, so requests to that route are named
    by its own path with one warning. A new table replaces the old whole, so a request on another task never reads a
    half-built one
    """
    table = _ROUTE_TABLES.get(app)
    found = table.paths.get(id(route)) if table else None
    if found is None and (table is None or table.route_count != len(app.routes)):
        table = _ROUTE_TABLES[app] = _read_route_table(app)
        found = table.paths.get(id(route))
    if found is not None:
        return found
    if table is not None and id(route) not in table.unresolved:
        table.unresolved.add(id(route))
        logger.warning("Route %s is in no route table of its app, so requests to it are named by its own path", getattr(route, "path", None))
    return None


def route_template(scope) -> str:
    """Return the matched route's full template, or the placeholder when no route matched

    The template has the prefix of every router the route is included through, so it is the path a
    client calls with its parameters in braces. A scope with no app, such as one built by hand, names
    the route by its own path
    """
    route = scope.get("route")
    if route is None:
        return UNMATCHED_ROUTE
    app = scope.get("app")
    template = _full_template(app, route) if app is not None else None
    return template or getattr(route, "path", None) or UNMATCHED_ROUTE


class RequestObserverMiddleware:
    """Tell the observers about every HTTP request once it is answered

    Outermost, so a request refused by an inner layer, such as an oversized body, and a request that
    ends in an unhandled error reach the observers too
    """

    def __init__(self, app) -> None:
        """Wrap an ASGI app

        Args:
            app: ASGI application this wraps
        """
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        """Run the app, then tell the observers about the request with the status it answered"""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        # What an unhandled error leaves, since the server answers it with a 500 after this layer sees it
        status = 500

        async def send_noting_status(message) -> None:
            """Pass the message on, keeping the status of the response start"""
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_noting_status)
        finally:
            record = RequestRecord(
                scope=scope,
                method=scope["method"] if scope["method"] in _STANDARD_METHODS else OTHER_METHOD,
                route=route_template(scope),
                status=status,
                duration_seconds=time.perf_counter() - started,
            )
            for observer in tuple(_observers):
                try:
                    observer(record)
                except Exception:
                    logger.exception("A request observer failed")
