"""The full path template of a served route, through every router it is nested in

These tests catch a nested route answering with only its own router's prefix, a route added after the
first lookup going unfound, and an entry left by a dropped route answering for a new route that took
its identity
"""

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute

from app import route_table
from app.route_table import full_path_template


def _route(app: FastAPI, path: str) -> APIRoute:
    """Return the app's route whose own path is the one given"""
    return next(route for _, route in route_table.walk_routes(app.routes) if route.path == path)


def _nested_app() -> FastAPI:
    """Build an app with a route two routers deep"""
    inner = APIRouter(prefix="/inner")
    inner.add_api_route("/{item_id}", lambda item_id: item_id, methods=["POST"])
    outer = APIRouter(prefix="/outer")
    outer.include_router(inner)
    app = FastAPI()
    app.include_router(outer)
    return app


def test_a_nested_route_has_every_router_prefix_in_front():
    """A route two routers deep answers with both prefixes"""
    app = _nested_app()

    assert full_path_template(app, _route(app, "/inner/{item_id}")) == "/outer/inner/{item_id}"


def test_a_route_added_after_the_first_lookup_is_found():
    """The table is read again when a route it has never seen is asked about"""
    app = _nested_app()
    full_path_template(app, _route(app, "/inner/{item_id}"))

    app.add_api_route("/later", lambda: None, methods=["POST"])

    assert full_path_template(app, _route(app, "/later")) == "/later"


def test_an_entry_left_under_a_reused_identity_is_not_taken_for_the_new_route(monkeypatch):
    """A new route sharing a dropped route's identity is answered with its own path"""
    app = _nested_app()
    app.add_api_route("/new", lambda: None, methods=["POST"])
    new = _route(app, "/new")
    dropped = APIRoute("/dropped", lambda: None, methods=["POST"])
    # Python may hand a freed route's identity to a new one. This entry stands in for that directly
    monkeypatch.setitem(route_table._FULL_PATHS, id(app), {id(new): (dropped, "/dropped")})

    assert full_path_template(app, new) == "/new"
