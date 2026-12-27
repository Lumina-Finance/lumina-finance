from collections.abc import AsyncIterator

import pytest

from app.config.runtime import ALLOWED_ORIGINS
from app.request_security import MAX_SIGNED_OUT_BODY_BYTES
from app.request_shape import MAX_REQUEST_BODY_BYTES
from tests.routes.support import _create_user, _get_auth_header

# The declared-length refusal happens before routing decides anything, so any route works for it. The
# counted refusal needs a route that reads a body. This one reads it before it resolves its dependencies,
# so an unauthenticated caller still reaches the count. Its form holds a part of an import, the largest
# the app sends, so its own limit is the one every request has
_TARGET_PATH = "/transactions/import/runs/00000000-0000-4000-8000-000000000001/rows"

_SIGN_IN_REFUSAL = {"detail": "Please sign in to send a request this large"}
_SIZE_REFUSAL = {"detail": "Request body is too large"}
_JSON = {"content-type": "application/json"}


def test_the_request_body_limits_are_1_mib_and_64_kib_signed_out():
    """The limits are the ones the app states, whatever they are written as"""
    assert MAX_REQUEST_BODY_BYTES == 1024 * 1024
    assert MAX_SIGNED_OUT_BODY_BYTES == 64 * 1024


def _payload(size: int, *, declared: bool) -> bytes | AsyncIterator[bytes]:
    """Return a body of a size, sent whole with its length declared or in chunks without one"""
    if declared:
        return b"x" * size

    async def stream() -> AsyncIterator[bytes]:
        """Yield the body in chunks"""
        for sent in range(0, size, 256 * 1024):
            yield b"x" * min(256 * 1024, size - sent)

    return stream()


@pytest.mark.parametrize(("path", "declared"), [(_TARGET_PATH, True), (_TARGET_PATH, False), ("/auth/login", True)])
async def test_a_signed_out_body_over_64_kib_is_refused(client, path, declared):
    """A stranger's large body is refused with the challenge that has the app renew an expired sign-in"""
    response = await client.post(path, content=_payload(MAX_SIGNED_OUT_BODY_BYTES + 1, declared=declared))

    assert response.status_code == 401
    assert response.json() == _SIGN_IN_REFUSAL
    assert response.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("declared", [True, False])
async def test_a_signed_in_body_over_64_kib_reaches_the_route(client, declared):
    """A part of an import is up to 750 KiB, so a signed-in body is handed on and the route decides the outcome"""
    headers = _get_auth_header(await _create_user(client))

    response = await client.post(_TARGET_PATH, headers=headers, content=_payload(750 * 1024, declared=declared))

    assert response.status_code == 422


@pytest.mark.parametrize("declared", [True, False])
@pytest.mark.parametrize("signed_in", [True, False])
async def test_a_body_larger_than_its_routes_form_can_hold_is_refused(client, declared, signed_in):
    """A sign-in needs an email and a password, so 40 KiB is no sign-in the app sent, whoever sent it

    The form alone decides here, since the size is one any sender may use on another route
    """
    headers = _get_auth_header(await _create_user(client)) if signed_in else {}

    response = await client.post("/auth/login", headers=headers, content=_payload(40 * 1024, declared=declared))

    assert response.status_code == 413
    assert response.json() == _SIZE_REFUSAL


@pytest.mark.parametrize("content_type", ["application/json", "text/plain"])
@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/auth/login", '{"email": [], "password": "x"}'),
        ("/auth/login", "[" * 10_000),
        ("/import-rules", '{"conditions": [{"conditions": [{"value": []}]}]}'),
    ],
    ids=["one level too many", "10,000 levels", "one level past the deepest form"],
)
async def test_a_body_nested_deeper_than_its_routes_form_is_refused_unparsed(client, path, body, content_type):
    """The parser would build every level before the form is checked, whatever type the body is sent as"""
    response = await client.post(path, content=body, headers={"content-type": content_type})

    assert response.status_code == 422
    assert response.json() == {"detail": "Request body is nested too deeply"}


@pytest.mark.parametrize(
    ("body", "detail"),
    [
        (b'{"email": [[]], "password": "x"}', "Request body is nested too deeply"),
        ('{"email": "a@example.com"}'.encode("utf-16-le"), "Request body must be sent as UTF-8"),
    ],
    ids=["nested", "utf-16"],
)
@pytest.mark.parametrize("cut", [12, 1_000], ids=["in two pieces", "with an empty last piece"])
async def test_a_body_arriving_in_pieces_is_checked_whole(client, body, detail, cut):
    """The last piece may be empty or look harmless by itself, so the pieces are checked together"""

    async def stream() -> AsyncIterator[bytes]:
        """Yield the body cut at a place"""
        yield body[:cut]
        yield body[cut:]

    response = await client.post("/auth/login", content=stream(), headers=_JSON)

    assert response.status_code == 422
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize("encoding", ["utf-16-le", "utf-16-be", "utf-16", "utf-32-le", "utf-32-be", "utf-32"])
async def test_a_body_in_an_encoding_the_app_never_sends_is_refused(client, encoding):
    """The JSON parser reads UTF-16 and UTF-32 too, and in them neither levels nor a NUL can be found"""
    body = '{"email": "a@example.com", "password": "x"}'.encode(encoding)

    response = await client.post("/auth/login", content=body, headers=_JSON)

    assert response.status_code == 422
    assert response.json() == {"detail": "Request body must be sent as UTF-8"}


async def test_brackets_and_quotes_in_a_text_are_no_nesting(client):
    """A password may be made of brackets, quotes and backslashes, so the login runs"""
    response = await client.post("/auth/login", json={"email": "a@example.com", "password": '[{"[\\"{[é' * 4})

    assert response.status_code == 401


async def test_body_under_the_cap_reaches_the_route(client):
    """A body within the cap is passed through, so the route decides the outcome

    Unauthenticated here, so the answer is the route's own rejection rather than the guard's,
    which is what shows the request was handed on. A 404 would mean the path below has been
    renamed and this stopped testing anything
    """
    response = await client.post("/transactions/import/runs", json={"expected_transaction_count": 1})

    assert response.status_code not in (413, 404)
    assert response.json() != _SIGN_IN_REFUSAL


@pytest.mark.parametrize("declared", [True, False])
@pytest.mark.parametrize(
    ("size", "status", "detail"),
    [
        (MAX_SIGNED_OUT_BODY_BYTES + 1, 401, _SIGN_IN_REFUSAL),
        (MAX_REQUEST_BODY_BYTES + 1, 413, _SIZE_REFUSAL),
    ],
)
async def test_a_refusal_carries_cors_headers(client, size, status, detail, declared):
    """A refused body still carries CORS headers, so a browser reports the refusal rather than a CORS failure

    The middleware is installed before CORS so CORS wraps it. Reversed, the rejection would
    leave the response without the headers and the browser would report the wrong problem
    """
    # The test environment sets APP_URL, so the CORS layer is installed with it as an origin
    origin = ALLOWED_ORIGINS[0]
    sender = _get_auth_header(await _create_user(client)) if status == 413 else {}

    response = await client.post(_TARGET_PATH, content=_payload(size, declared=declared), headers={"Origin": origin, **sender})

    assert response.status_code == status
    assert response.json() == detail
    assert response.headers["access-control-allow-origin"] == origin


async def test_a_refusal_does_not_inherit_an_earlier_requests_origin(client):
    """One rejection's CORS headers must not survive onto the next

    The CORS layer writes its headers into the response message it is handed, so a shared
    message would carry the first caller's origin onto every later rejection, including one
    the CORS layer never looked at
    """
    origin = ALLOWED_ORIGINS[0]
    oversized = _payload(MAX_REQUEST_BODY_BYTES + 1, declared=True)
    await client.post(_TARGET_PATH, content=oversized, headers={"Origin": origin})

    without_origin = await client.post(_TARGET_PATH, content=oversized)

    assert without_origin.status_code == 413
    assert "access-control-allow-origin" not in without_origin.headers
    assert "vary" not in without_origin.headers
