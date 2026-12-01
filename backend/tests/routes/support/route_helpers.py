"""Route table helpers"""

from collections.abc import Iterator

from fastapi.routing import APIRoute

from app.main import app
from app.route_table import walk_routes


def served_routes() -> Iterator[tuple[str, APIRoute]]:
    """Yield the full path and route of every route the app serves, through however many routers it is nested in

    The schema is no help here, since a route can be left out of it, as the app handoff is. A route a test
    module adds to the app is served too, so a caller that wants the app's own routes skips those

    Yields:
        The route's path with every router prefix in front, and the route
    """
    yield from walk_routes(app.routes)
