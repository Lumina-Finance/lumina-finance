from collections.abc import AsyncIterator

import pytest

from app.config.runtime import ALLOWED_ORIGINS
from app.request_security import MAX_REQUEST_BODY_BYTES, MAX_SIGNED_OUT_BODY_BYTES
from tests.routes.support import _create_user, _get_auth_header

# Any route works for the declared-length refusal, which happens before routing decides
# anything. The counted refusal needs a route that reads a body, which this one does before
# it resolves its dependencies, so an unauthenticated caller still reaches the count
_TARGET_PATH = "/transactions/import/runs"

_SIGN_IN_REFUSAL = {"detail": "Please sign in to send a request this large"}


def test_the_request_body_limits_are_5_mib_and_64_kib_signed_out():
    """The limits are the ones the app states, whatever they are written as"""
    assert MAX_REQUEST_BODY_BYTES == 5 * 1024 * 1024
    assert MAX_SIGNED_OUT_BODY_BYTES == 64 * 1024


def _payload(size: int, *, declared: bool) -> bytes | AsyncIterator[bytes]:
    """Return a body of a size, sent whole with its length declared or in chunks without one"""
    if declared:
        return b"x" * size

    async def stream() -> AsyncIterator[bytes]:
        """Yield the body in chunks"""
        for sent in range(0, size, 1024 * 1024):
            yield b"x" * min(1024 * 1024, size - sent)

    return stream()


@pytest.mark.parametrize("declared", [True, False])
@pytest.mark.parametrize("path", [_TARGET_PATH, "/auth/login"])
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


async def test_body_under_the_cap_reaches_the_route(client):
    """A body within the cap is passed through, so the route decides the outcome

    Unauthenticated here, so the answer is the route's own rejection rather than the guard's,
    which is what shows the request was handed on. A 404 would mean the path below has been
    renamed and this stopped testing anything
    """
    response = await client.post(_TARGET_PATH, json={"expected_transaction_count": 1})

    assert response.status_code not in (413, 404)
    assert response.json() != _SIGN_IN_REFUSAL


@pytest.mark.parametrize("declared", [True, False])
@pytest.mark.parametrize(
    ("size", "status", "detail"),
    [
        (MAX_SIGNED_OUT_BODY_BYTES + 1, 401, _SIGN_IN_REFUSAL),
        (MAX_REQUEST_BODY_BYTES + 1, 413, {"detail": "Request body is too large"}),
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
