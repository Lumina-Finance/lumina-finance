"""The browser demo's recorded answers, checked against the routes that would give them today"""

import json
import types
from pathlib import Path
from typing import Annotated, Any, Union, get_args, get_origin
from urllib.parse import parse_qsl, urlsplit

import pytest
from fastapi.routing import APIRoute, iter_route_contexts
from pydantic import BaseModel, TypeAdapter
from starlette.routing import Match

from app.main import app
from app.schemas.auth import AuthResponse

# Read when the module is collected, so a missing recording fails the run instead of skipping its tests
_RECORDING = json.loads((Path(__file__).parents[3] / "frontend" / "src" / "demo" / "recording.json").read_text())
_SUCCESSFUL = {key: answer for key, answer in _RECORDING["responses"].items() if 200 <= answer["status"] < 300}


def _find_route(method: str, path: str) -> APIRoute | None:
    # Through the route contexts, since the app keeps each included router as one entry of its own
    # and only the contexts reach the routes inside it with the prefixes they were included under
    scope = {"type": "http", "method": method, "path": path}
    for context in iter_route_contexts(app.routes):
        if isinstance(context.original_route, APIRoute) and context.matches(scope)[0] == Match.FULL:
            return context.original_route
    return None


def _query_names(dependant) -> set[str]:
    names = {param.alias for param in dependant.query_params}
    for sub_dependant in dependant.dependencies:
        names |= _query_names(sub_dependant)
    return names


def _to_field_names(annotation: Any, value: Any) -> Any:
    """Rename the keys a model sends under a serialization alias back to its field names, since validation only reads the names"""
    origin = get_origin(annotation)
    args = get_args(annotation)
    if value is None:
        return None
    if origin is Annotated:
        return _to_field_names(args[0], value)
    if origin in (Union, types.UnionType):
        for member in args:
            candidate = _to_field_names(member, value)
            try:
                TypeAdapter(member).validate_python(candidate)
            except ValueError:
                continue
            return candidate
        return value
    if isinstance(value, list) and args:
        return [_to_field_names(args[0], item) for item in value]
    if isinstance(value, dict) and origin is dict:
        return {key: _to_field_names(args[1], item) for key, item in value.items()}
    if isinstance(value, dict) and isinstance(annotation, type) and issubclass(annotation, BaseModel):
        renamed = dict(value)
        for name, field in annotation.model_fields.items():
            alias = field.serialization_alias
            if alias and alias != name and not field.alias and not field.validation_alias and alias in renamed:
                renamed[name] = renamed.pop(alias)
        return {
            key: _to_field_names(annotation.model_fields[key].annotation, item) if key in annotation.model_fields else item
            for key, item in renamed.items()
        }
    return value


def _served(response_model: Any, body: Any, exclude_none: bool) -> Any:
    """What the route would send for this body: validated into its schema and written back out the way FastAPI writes it"""
    adapter = TypeAdapter(response_model)
    validated = adapter.validate_python(_to_field_names(response_model, body))
    return adapter.dump_python(validated, mode="json", by_alias=True, exclude_none=exclude_none)


def _user_schema() -> Any:
    login = _find_route("POST", "/auth/login")
    assert login is not None, "no route answers POST /auth/login"
    auth_response = next(member for member in get_args(login.response_model) if isinstance(member, type) and issubclass(member, AuthResponse))
    return auth_response.model_fields["user"].annotation


@pytest.mark.parametrize("key", _SUCCESSFUL, ids=list(_SUCCESSFUL))
def test_recorded_answer_is_what_its_route_serves(key):
    """A renamed, removed, added or retyped field, a changed route or a query it no longer reads fails the recording that holds it"""
    method, target = key.split(" ", 1)
    url = urlsplit(target)
    route = _find_route(method, url.path)
    assert route is not None, f"no route answers {key}"

    unknown = {name for name, _ in parse_qsl(url.query, keep_blank_values=True)} - _query_names(route.dependant)
    assert not unknown, f"{key} sends query parameters the route does not read: {sorted(unknown)}"

    body = _SUCCESSFUL[key]["body"]
    if route.response_model is None:
        assert body is None and _SUCCESSFUL[key]["status"] == 204, f"{key} has no response model to check its body against"
        return
    assert _served(route.response_model, body, route.response_model_exclude_none) == body


def test_recorded_user_is_what_sign_in_serves():
    """The signed-in user the demo starts with matches the schema sign-in answers with"""
    assert _served(_user_schema(), _RECORDING["user"], exclude_none=False) == _RECORDING["user"]


def test_recorded_body_with_an_extra_field_is_caught():
    """The comparison must reject a body the route would not send, or the tests above pass whatever the recording holds"""
    user = {**_RECORDING["user"], "field_the_api_never_sent": True}

    assert _served(_user_schema(), user, exclude_none=False) != user
