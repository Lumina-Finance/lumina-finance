"""Request observer middleware tests driving it as a plain ASGI app, for what a route test cannot set up"""

import logging
from types import SimpleNamespace

from fastapi import APIRouter, FastAPI
from httpx import ASGITransport, AsyncClient

from app.request_hook import OTHER_METHOD, UNMATCHED_ROUTE, RequestObserverMiddleware, observe_requests, route_template


async def _ok_app(scope, receive, send) -> None:
    """Minimal ASGI app answering 200"""
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b""})


async def _failing_app(scope, receive, send) -> None:
    """ASGI app ending in an unhandled error before it answers"""
    raise RuntimeError("deliberate failure")


async def _receive():
    return {"type": "http.request", "body": b""}


async def _send(_message) -> None:
    return None


def _scope(**extra) -> dict:
    """Return an HTTP scope for a plain request"""
    return {"type": "http", "method": "GET", "path": "/", "headers": [], **extra}


async def test_an_observer_gets_the_route_template_status_and_duration(request_records):
    """The record names the matched route's template, never the path that was requested"""
    scope = _scope(path="/accounts/42", route=SimpleNamespace(path="/accounts/{account_id}"))

    await RequestObserverMiddleware(_ok_app)(scope, _receive, _send)

    assert len(request_records) == 1
    record = request_records[0]
    assert (record.method, record.route, record.status) == ("GET", "/accounts/{account_id}", 200)
    assert record.duration_seconds >= 0


async def test_a_request_no_route_matched_gets_the_placeholder(request_records):
    """A path no route matches never reaches the observers"""
    await RequestObserverMiddleware(_ok_app)(_scope(path="/wp-admin/secret-probe"), _receive, _send)

    assert request_records[0].route == UNMATCHED_ROUTE


async def test_an_unhandled_error_is_reported_as_a_500_and_still_raised(request_records):
    """The observers hear of a request that ends in an error, and the error still reaches the server"""
    try:
        await RequestObserverMiddleware(_failing_app)(_scope(), _receive, _send)
    except RuntimeError:
        pass
    else:
        raise AssertionError("the error was swallowed")

    assert request_records[0].status == 500


async def test_a_method_outside_the_standard_set_is_folded_into_one_value(request_records):
    """A client choosing odd methods cannot grow what an observer keeps per method"""
    await RequestObserverMiddleware(_ok_app)(_scope(method="FUZZ-1234"), _receive, _send)

    assert request_records[0].method == OTHER_METHOD


async def test_an_observer_that_fails_does_not_stop_the_others_or_the_request(request_records, caplog):
    """A broken observer is logged, the observers after it still run, and the response is unaffected"""

    def broken(_record) -> None:
        raise ValueError("deliberate failure")

    observe_requests(broken)
    later: list = []
    observe_requests(later.append)

    await RequestObserverMiddleware(_ok_app)(_scope(), _receive, _send)

    assert len(request_records) == 1
    assert len(later) == 1
    assert "A request observer failed" in caplog.text


def _app_serving(*routers: tuple[APIRouter, str]) -> FastAPI:
    """Return a throwaway app, behind the observer layer, that includes each router under its prefix"""
    app = FastAPI()
    app.add_middleware(RequestObserverMiddleware)
    for router, prefix in routers:
        app.include_router(router, prefix=prefix)
    return app


async def _get(app: FastAPI, path: str) -> None:
    """Send a GET to the app, in process"""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get(path)).status_code == 200


def _router_with(prefix: str, path: str) -> APIRouter:
    """Return a router with one GET route at the path"""
    router = APIRouter(prefix=prefix)

    @router.get(path)
    async def _route() -> dict:
        return {}

    return router


async def test_a_route_added_after_the_first_request_is_still_named_in_full(request_records):
    """A table read before a router is included does not leave that router's routes named by their inner path"""
    app = _app_serving((_router_with("", "/ping"), ""))
    await _get(app, "/ping")

    outer = APIRouter(prefix="/v1")
    outer.include_router(_router_with("/inner", "/x"))
    app.include_router(outer)
    await _get(app, "/v1/inner/x")

    assert [record.route for record in request_records] == ["/ping", "/v1/inner/x"]


async def test_one_router_included_in_two_apps_is_named_by_each_apps_prefix(request_records):
    """Each app names the shared router's route by the prefix that app includes it under"""
    shared = _router_with("/inner", "/x")

    await _get(_app_serving((shared, "/one")), "/one/inner/x")
    await _get(_app_serving((shared, "/two")), "/two/inner/x")

    assert [record.route for record in request_records] == ["/one/inner/x", "/two/inner/x"]


def test_a_route_its_app_does_not_list_is_named_by_its_own_path_and_reported_once(caplog):
    """A route outside the app's own table, such as one a sub-router serves, keeps its path and does not flood the log"""
    scope = {"app": FastAPI(), "route": SimpleNamespace(path="/stray")}

    with caplog.at_level(logging.WARNING):
        assert route_template(scope) == "/stray"
        assert route_template(scope) == "/stray"

    assert caplog.text.count("is in no route table") == 1


async def test_non_http_traffic_reaches_no_observer(request_records):
    """Lifespan traffic passes through without a record"""
    await RequestObserverMiddleware(_ok_app)({"type": "lifespan"}, _receive, _send)

    assert request_records == []
