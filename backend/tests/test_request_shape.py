"""The limits worked out from a form, checked against the largest body that form can honestly be sent"""

import json
import uuid
from typing import Annotated, Any, Literal

import pytest
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from app.request_shape import FREE_LEVELS, MAX_REQUEST_BODY_BYTES, MIN_BODY_BYTES, OPEN_PART_BYTES, body_limits, count_levels

# Written as the six bytes \u001f, the longest JSON.stringify makes any character
_LONGEST_CHARACTER = "\x1f"


class _Text(BaseModel):
    """A form with one long text that may be left out"""

    text: str | None = Field(None, max_length=5_000)


class _Row(BaseModel):
    """A row of the lists below"""

    id: uuid.UUID
    kind: Literal["income", "expense"]
    note: str | None = Field(max_length=20)


class _Rows(BaseModel):
    """A form with a list that has a maximum"""

    rows: list[_Row] = Field(max_length=500)


class _Named(BaseModel):
    """A form with entries under names it doesn't list"""

    notes: dict[Annotated[str, Field(max_length=10)], Annotated[str, Field(max_length=100)]] = Field(max_length=50)


class _OpenList(BaseModel):
    """A form with a list of any length that may be left out"""

    ids: list[uuid.UUID] | None = None


class _OpenText(BaseModel):
    """A form with a text of any length"""

    text: str


class _OpenItems(BaseModel):
    """A form whose list has a maximum and whose items do not"""

    texts: list[str] = Field(max_length=2)


class _OpenNames(BaseModel):
    """A form with entries under names of any length"""

    counts: dict[str, int] = Field(max_length=2)


class _AnyValue(BaseModel):
    """A form with an object it leaves to someone else to read, as a passkey's answer is"""

    credential: dict[str, Any]


class _Huge(BaseModel):
    """A form that could hold more than any request may"""

    rows: list[_Text] = Field(max_length=5_000)


class _Small(BaseModel):
    """A form of one number"""

    amount: int


def _limits_of(form: type[BaseModel]):
    """Return the limits of a route that reads the form"""

    async def endpoint(data: form):
        """Never called"""

    return body_limits(APIRoute("/", endpoint, methods=["POST"]))


_ID = str(uuid.UUID(int=0))


@pytest.mark.parametrize(
    ("form", "largest", "levels"),
    [
        (_Text, {"text": _LONGEST_CHARACTER * 5_000}, 1),
        (_Rows, {"rows": [{"id": _ID, "kind": "expense", "note": _LONGEST_CHARACTER * 20}] * 500}, 3),
        (_Named, {"notes": {f"{_LONGEST_CHARACTER * 8}{n:02}": _LONGEST_CHARACTER * 100 for n in range(50)}}, 2),
    ],
    ids=["a text", "a list of objects", "entries under free names"],
)
def test_the_largest_body_a_form_can_hold_fits_its_limits_and_not_much_more_does(form, largest, levels):
    """The limit leaves room for every honest request, and stays within twice the largest one"""
    limits = _limits_of(form)
    body = json.dumps(largest).encode()

    assert form.model_validate_json(body)
    assert len(body) <= limits.max_bytes < 2 * len(body)
    assert count_levels(body) == limits.max_levels == levels


def test_a_small_form_leaves_room_for_a_value_that_is_too_long():
    """A value somewhat over its field's maximum gets the field's own refusal, so no limit is as small as the form"""
    assert _limits_of(_Small).max_bytes == MIN_BODY_BYTES


@pytest.mark.parametrize("form", [_OpenList, _OpenText, _OpenItems, _OpenNames, _AnyValue])
def test_a_part_with_no_maximum_adds_a_fixed_room(form):
    """A list, a text or an object of any length can't set a limit, so it gets the same room in every form"""
    assert OPEN_PART_BYTES < _limits_of(form).max_bytes < OPEN_PART_BYTES + 1_024


def test_no_form_allows_more_than_any_request_may_hold():
    """A form that could hold 150 MB still takes no more than the limit of every request"""
    assert _limits_of(_Huge).max_bytes == MAX_REQUEST_BODY_BYTES


def test_a_part_taking_any_json_may_nest_more_than_its_form_shows():
    """The form can't say how deep such a part nests, so the part gets a fixed number of levels under the form's own"""
    assert _limits_of(_AnyValue).max_levels == FREE_LEVELS + 2


async def _without_a_form():
    """Stands for a route that reads its body itself, or takes none"""


@pytest.mark.parametrize("route", [None, APIRoute("/", _without_a_form, methods=["POST"])], ids=["no route", "no form"])
def test_a_route_without_a_form_has_a_size_limit_alone(route):
    """Its body isn't JSON, so brackets in it say nothing"""
    limits = body_limits(route)

    assert (limits.max_bytes, limits.max_levels) == (OPEN_PART_BYTES, None)


@pytest.mark.parametrize(
    ("body", "levels"),
    [
        (b"", 0),
        (b'"text"', 0),
        (b"{}", 1),
        (b'{"a": [{"b": 1}, {}], "c": []}', 3),
        (b"[[], [], []]", 2),
        (b"[[[[", 4),
        (b'{"a": "[[[[{{{{"}', 1),
        (rb'{"a": "\"[[[["}', 1),
        (rb'{"a": "\\", "b": [[]]}', 3),
        (rb'{"a": "\\\"[[", "b": []}', 2),
        ('{"é[": "€[["}'.encode(), 1),
    ],
)
def test_levels_are_counted_outside_texts(body, levels):
    """Brackets inside a text are text, whatever escaped quotes and backslashes the text holds"""
    assert count_levels(body) == levels


def test_a_text_of_escaped_quotes_that_never_ends_is_counted_in_one_pass():
    """Reading the rest of the body again for each quote would keep the server busy for minutes on this one"""
    assert count_levels(b'["' + rb"\"" * 500_000) == 1
