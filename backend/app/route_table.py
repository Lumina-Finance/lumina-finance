"""Reading the full path template of each route the app serves

A route in a router included inside another router keeps only its own router's prefix in its path,
since FastAPI includes routers by reference and adds the outer prefixes as it matches. The full
template is found by walking the routers from the app down
"""

from collections.abc import Iterable, Iterator

from fastapi import FastAPI
from fastapi.routing import APIRoute

# Each app's route objects and their full templates, found once, since the table never changes while it serves.
# Routes compare by their fields rather than hash, so the table is keyed by identity. It keeps each route beside
# its path, so a later route that took a freed route's identity is told apart
_FULL_PATHS: dict[int, dict[int, tuple[APIRoute, str]]] = {}


def walk_routes(routes: Iterable, prefix: str = "") -> Iterator[tuple[str, APIRoute]]:
    """Yield the full path and route of every route in a table, through however many routers it is nested in

    Args:
        routes: The routes to walk, such as an app's
        prefix: The path the routes are nested under

    Yields:
        The route's path with every router prefix in front, and the route
    """
    for route in routes:
        if hasattr(route, "original_router"):
            yield from walk_routes(route.original_router.routes, prefix + route.include_context.prefix)
        elif isinstance(route, APIRoute):
            yield prefix + route.path, route


def full_path_template(app: FastAPI, route: APIRoute) -> str:
    """Return a served route's full path template, with every router prefix in front

    Args:
        app: The app serving the route, as the request's scope names it
        route: The route the request matched
    """
    found = _FULL_PATHS.get(id(app), {}).get(id(route))
    if found is None or found[0] is not route:
        # A route added after the table was read, such as one a test adds, is found by reading it again
        _FULL_PATHS[id(app)] = {id(served): (served, path) for path, served in walk_routes(app.routes)}
        found = _FULL_PATHS[id(app)][id(route)]
    return found[1]
