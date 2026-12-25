"""Works out how large and how deeply nested a request can honestly be, from the form its route reads

A form here is the model a route declares for its body. A request past what its form can hold came from
no page of the app, so it can be refused before the JSON parser spends time on it. The limits follow the
form, so a new route or field needs no limit of its own written anywhere
"""

import re
from dataclasses import dataclass
from functools import cache
from itertools import accumulate
from typing import Any

from fastapi.routing import APIRoute
from pydantic import TypeAdapter

_KIB = 1024

# The most any request may hold. An import goes in parts of at most 750 KiB, the largest the app sends
MAX_REQUEST_BODY_BYTES = 1024 * _KIB

# Every form takes this much, so a value somewhat too long is still refused on its own field, in the
# field's own words, and not as a request too large
MIN_BODY_BYTES = 16 * _KIB

# What a list or an object with no stated maximum may add to its form, and what a route that reads its
# body without a form may be sent. About 1,600 ids fit
OPEN_PART_BYTES = 64 * _KIB

# How deep a value may nest where the form takes any JSON, such as a passkey's answer. A passkey's own
# answer nests 3 levels
FREE_LEVELS = 20

# JSON.stringify writes a character in 6 bytes at most, as an escape such as \u001f
_BYTES_PER_CHARACTER = 6

# Room for any number, date, time or id with its quotes
_SHORT_VALUE_BYTES = 64

# The quotes around a text, or the brackets around a list or an object
_ENCLOSING_BYTES = 2

# The comma after a value, and the colon after a name, each with a space
_SEPARATOR_BYTES = 2

_ESCAPE = re.compile(rb"\\.", re.DOTALL)
_TEXT = re.compile(rb'"[^"]*"')
_NOT_BRACKETS = bytes(set(range(256)) - set(b"[]{}"))
_LEVEL_CHANGE = {ord("["): 1, ord("{"): 1, ord("]"): -1, ord("}"): -1}


@dataclass(frozen=True)
class BodyLimits:
    """The most bytes and levels of nesting a route's body may have"""

    max_bytes: int

    # None for a route that reads its body without a form, whose body isn't JSON
    max_levels: int | None


@dataclass(frozen=True)
class _Extent:
    """The most a part of a form can take up, leaving out any list or object with no maximum"""

    size: int
    levels: int = 0

    # Whether the part holds a list, an object or a text with no maximum
    is_open: bool = False


_WITHOUT_A_FORM = BodyLimits(OPEN_PART_BYTES, None)


def body_limits(route: Any) -> BodyLimits:
    """Return the limits of the body a matched route may be sent

    Args:
        route: The route the request matched, or None when it matched none
    """
    if not isinstance(route, APIRoute) or route.body_field is None:
        return _WITHOUT_A_FORM
    return _form_limits(route.body_field.field_info.annotation)


@cache
def _form_limits(form: Any) -> BodyLimits:
    """Return a form's limits, worked out once, since a form never changes while the app serves"""
    schema = TypeAdapter(form).json_schema()
    extent = _measure(schema, schema.get("$defs", {}))
    size = extent.size + (OPEN_PART_BYTES if extent.is_open else 0)
    return BodyLimits(min(max(size, MIN_BODY_BYTES), MAX_REQUEST_BODY_BYTES), extent.levels)


def _measure(schema: dict[str, Any] | bool, definitions: dict[str, Any]) -> _Extent:
    """Return the most a part of a form can take up

    Args:
        schema: The part's JSON schema
        definitions: The schemas the form's parts refer to by name
    """
    if isinstance(schema, bool):
        return _Extent(0, FREE_LEVELS, is_open=True)
    if "$ref" in schema:
        return _measure(definitions[schema["$ref"].rpartition("/")[2]], definitions)

    choices = schema.get("anyOf") or schema.get("oneOf")
    if choices:
        measured = [_measure(choice, definitions) for choice in choices]
        return _Extent(
            max(extent.size for extent in measured),
            max(extent.levels for extent in measured),
            any(extent.is_open for extent in measured),
        )

    match schema.get("type"):
        case "object":
            return _measure_object(schema, definitions)
        case "array":
            item = _measure(schema.get("items", True), definitions)
            most = schema.get("maxItems")
            size = _ENCLOSING_BYTES + (most or 0) * (item.size + _SEPARATOR_BYTES)
            return _Extent(size, item.levels + 1, item.is_open or most is None)
        case "string":
            return _measure_text(schema)
        case "integer" | "number" | "boolean" | "null":
            return _Extent(_SHORT_VALUE_BYTES)
        case _:
            # A fixed set of texts carries no type when it mixes kinds, and any other part without one takes any JSON
            return _measure_text(schema) if "enum" in schema or "const" in schema else _Extent(0, FREE_LEVELS, is_open=True)


def _measure_text(schema: dict[str, Any]) -> _Extent:
    """Return the most a text can take up, open when the form sets it no length"""
    longest = schema.get("maxLength")
    if longest is not None:
        return _Extent(_ENCLOSING_BYTES + longest * _BYTES_PER_CHARACTER)
    if "enum" in schema or "const" in schema:
        allowed = schema.get("enum", [schema.get("const")])
        return _Extent(_ENCLOSING_BYTES + max(len(str(value)) for value in allowed) * _BYTES_PER_CHARACTER)

    # A date, a time or an id is as long as its format, and only a plain text can be any length
    return _Extent(_SHORT_VALUE_BYTES, is_open="format" not in schema)


def _measure_object(schema: dict[str, Any], definitions: dict[str, Any]) -> _Extent:
    """Return the most an object can take up, with the fields it names and the entries it takes under other names"""
    size, levels, is_open = _ENCLOSING_BYTES, 0, False
    for name, field in schema.get("properties", {}).items():
        extent = _measure(field, definitions)
        size += _ENCLOSING_BYTES + len(name) + 2 * _SEPARATOR_BYTES + extent.size
        levels, is_open = max(levels, extent.levels), is_open or extent.is_open

    entries = schema.get("additionalProperties", False)
    if entries is not False:
        entry = _measure(entries, definitions)
        names = schema.get("propertyNames", {})
        name = _measure_text(names)
        # Names from a fixed list bound the entries as a stated maximum does
        most = schema.get("maxProperties", len(names["enum"]) if "enum" in names else None)
        size += (most or 0) * (name.size + entry.size + 2 * _SEPARATOR_BYTES)
        levels, is_open = max(levels, entry.levels), is_open or entry.is_open or name.is_open or most is None
    return _Extent(size, levels + 1, is_open)


def count_levels(body: bytes) -> int:
    """Return how deep a UTF-8 JSON body nests, without parsing it

    Every pass reads the body once, whatever it holds. Escapes go before texts, because one pattern
    matching both would read the rest of the body again for each quote of a text that never ends. Text
    that isn't JSON gives some number too, and is left for the parser to refuse

    Args:
        body: The body as sent
    """
    brackets = _TEXT.sub(b"", _ESCAPE.sub(b"", body)).translate(None, _NOT_BRACKETS)
    return max(accumulate(map(_LEVEL_CHANGE.__getitem__, brackets)), default=0)
