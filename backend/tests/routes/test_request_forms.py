"""A request carrying a field its route doesn't list is refused, at the top of the body and inside it"""

from collections.abc import Iterator

import pytest
from pydantic import TypeAdapter

from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.route_helpers import served_routes


def _objects_taking_unknown_fields() -> Iterator[str]:
    """Yield the route and name of each object a request may carry whose unknown fields would be dropped

    An object with no fields of its own, such as a passkey's answer, takes any name on purpose
    """
    for path, route in served_routes():
        # A route a test module adds to the app is no part of the API
        if route.body_field is None or not route.endpoint.__module__.startswith("app."):
            continue
        schema = TypeAdapter(route.body_field.field_info.annotation).json_schema()
        for part in [schema, *schema.get("$defs", {}).values()]:
            if "properties" in part and part.get("additionalProperties") is not False:
                yield f"{path}: {part['title']}"


def test_every_request_model_refuses_a_field_it_does_not_list():
    """A model for a request, or for an object inside one, is built on RequestModel"""
    assert list(_objects_taking_unknown_fields()) == []


@pytest.mark.parametrize(
    ("method", "path", "body", "place"),
    [
        (
            "PUT",
            "/me/runway-settings",
            {"account_ids": [], "thresholds": {"risky_below_months": 3, "healthy_at_months": 6, "spare": 1}},
            ["thresholds", "spare"],
        ),
        (
            "POST",
            "/transactions/import/held-bank-transactions",
            {"items": [], "spare": 1},
            ["spare"],
        ),
    ],
    ids=["in an object an answer shares", "beside an empty list"],
)
async def test_an_unknown_field_is_refused_by_name_and_nothing_is_saved(client, method, path, body, place):
    """The answer names the field, and the rest of the request isn't acted on"""
    headers = _get_auth_header(await _create_user(client))

    with client.expecting_no_change():
        resp = await client.request(method, path, json=body, headers=headers)

    assert resp.status_code == 422
    assert ("extra_forbidden", ["body", *place]) in [(error["type"], error["loc"]) for error in resp.json()["detail"]]
