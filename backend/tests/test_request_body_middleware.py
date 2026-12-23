"""Request body size guard tests driving the middleware as a plain ASGI app

The route-level tests cover the wiring inside the application. These drive the middleware
directly with small limits, which is what makes the boundaries and the counting cheap enough
to assert exactly
"""

import base64
from uuid import uuid4

import jwt
import pytest
from fastapi import HTTPException

from app import request_security
from app.config.jwt import JWT_ACCESS_PRIVATE_KEY, JWT_ALGORITHM
from app.request_security import RequestBodySizeLimitMiddleware
from app.services.auth.tokens import create_access_token, create_refresh_token

_CAP_BYTES = 64
_SIGNED_OUT_CAP_BYTES = 32


def _signed_in(scheme: str = "Bearer") -> tuple[bytes, bytes]:
    """Return the header of a request with a valid access token"""
    return (b"authorization", f"{scheme} {create_access_token(uuid4(), uuid4())[0]}".encode())


def _expired_token() -> str:
    """Return a token this app signed whose time has run out"""
    claims = jwt.decode(create_access_token(uuid4(), uuid4())[0], options={"verify_signature": False})
    return jwt.encode(claims | {"exp": claims["iat"] - 1}, JWT_ACCESS_PRIVATE_KEY, algorithm=JWT_ALGORITHM)


def _token_with_a_deep_header() -> str:
    """Return a made-up token whose header nests past what the JSON parser can follow"""
    header = base64.urlsafe_b64encode(b"[" * 600_000).decode()
    return f"{header}.e30.c2ln"


def _bearer(token: str) -> tuple[bytes, bytes]:
    """Return the header presenting a token"""
    return (b"authorization", f"Bearer {token}".encode())


# Each makes its headers when its test runs, so a token is never old enough to have expired on its own
_NOT_SIGNED_IN = {
    "no token": lambda: [],
    "a made-up token": lambda: [_bearer("made.up.token")],
    "a made-up token with a deep header": lambda: [_bearer(_token_with_a_deep_header())],
    "an expired token": lambda: [_bearer(_expired_token())],
    "a refresh token": lambda: [_bearer(create_refresh_token(uuid4(), uuid4())[0])],
    "a valid token under another scheme": lambda: [_signed_in("Basic")],
}


def _guard(app) -> RequestBodySizeLimitMiddleware:
    """Return the app behind a guard with small limits"""
    return RequestBodySizeLimitMiddleware(app, max_body_bytes=_CAP_BYTES, max_signed_out_body_bytes=_SIGNED_OUT_CAP_BYTES)


async def _reading_app(scope, receive, send) -> None:
    """Minimal ASGI app answering with whatever body it reads"""
    body = bytearray()
    more_body = True
    while more_body:
        message = await receive()
        if message["type"] != "http.request":
            break
        body += message.get("body", b"")
        more_body = message.get("more_body", False)

    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": bytes(body)})


def _scope(headers: list[tuple[bytes, bytes]]) -> dict:
    """Return an HTTP connection scope carrying the given headers"""
    return {"type": "http", "method": "POST", "path": "/", "headers": headers}


def _delivery(body: bytes, *, chunked: bool):
    """Return the request messages and headers for delivering a body

    Args:
        body: Request body to deliver
        chunked: Deliver in pieces with no declared length, as a chunked request does

    Returns:
        The headers paired with the messages the server would send
    """
    if chunked:
        headers = [(b"transfer-encoding", b"chunked")]
        pieces = [body[index : index + 16] for index in range(0, len(body), 16)] or [b""]
    else:
        headers = [(b"content-length", str(len(body)).encode())]
        pieces = [body]

    messages = [{"type": "http.request", "body": piece, "more_body": index < len(pieces) - 1} for index, piece in enumerate(pieces)]
    return headers, messages


async def _send_body(body: bytes, *, chunked: bool, sender: list[tuple[bytes, bytes]]) -> tuple[int, bytes]:
    """Run the guarded app over a request body and return its answer

    Args:
        body: Request body to deliver
        chunked: Deliver in pieces with no declared length
        sender: The headers saying who sent the request

    Returns:
        The response status paired with the body the app answered with
    """
    headers, messages = _delivery(body, chunked=chunked)
    answered: list[dict] = []

    async def receive():
        """Deliver the next request message, then report the client as gone"""
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message):
        """Record one response message"""
        answered.append(message)

    await _guard(_reading_app)(_scope([*headers, *sender]), receive, send)

    return answered[0]["status"], answered[1]["body"]


@pytest.mark.parametrize("chunked", [False, True])
@pytest.mark.parametrize("scheme", ["Bearer", "bearer"])
async def test_a_signed_in_body_at_the_cap_reaches_the_app_unchanged(chunked, scheme):
    """A body the size of the cap is accepted and arrives byte for byte, however the header writes its scheme"""
    payload = bytes(range(_CAP_BYTES))

    status, echoed = await _send_body(payload, chunked=chunked, sender=[_signed_in(scheme)])

    assert status == 200
    assert echoed == payload


@pytest.mark.parametrize("chunked", [False, True])
async def test_a_token_is_checked_once_however_many_pieces_the_body_arrives_in(monkeypatch, chunked):
    """The sender chooses how small the pieces are, and a check for each would keep the server busy"""
    checked: list[str] = []
    monkeypatch.setattr(request_security, "decode_access_token", checked.append)

    await _send_body(bytes(_CAP_BYTES), chunked=chunked, sender=[_signed_in()])

    assert len(checked) == 1


@pytest.mark.parametrize("chunked", [False, True])
async def test_a_body_at_the_signed_out_cap_needs_no_sign_in(chunked):
    """Signing in, or renewing an expired token, takes a small body and no access token"""
    payload = bytes(range(_SIGNED_OUT_CAP_BYTES))

    status, echoed = await _send_body(payload, chunked=chunked, sender=[])

    assert status == 200
    assert echoed == payload


@pytest.mark.parametrize(
    ("body_bytes", "make_sender", "status"),
    [
        *[(_SIGNED_OUT_CAP_BYTES + 1, make_sender, 401) for make_sender in _NOT_SIGNED_IN.values()],
        (_CAP_BYTES + 1, lambda: [], 413),
        (_CAP_BYTES + 1, lambda: [_signed_in()], 413),
    ],
    ids=[*_NOT_SIGNED_IN, "past the cap with no token", "past the cap with a valid token"],
)
async def test_a_declared_body_over_its_limit_is_refused_before_the_app_runs(body_bytes, make_sender, status):
    """A declared length past the limit is answered directly, with the app never reached"""
    reached: list[str] = []

    async def app(scope, receive, send):
        """Record that the app ran, which it should not"""
        reached.append(scope["path"])

    answered: list[dict] = []

    async def receive():
        """Never called, since an oversized declared length is refused unread"""
        raise AssertionError("an oversized declared length must not be read")

    async def send(message):
        """Record one response message"""
        answered.append(message)

    await _guard(app)(_scope([(b"content-length", str(body_bytes).encode()), *make_sender()]), receive, send)

    assert answered[0]["status"] == status
    assert reached == []


@pytest.mark.parametrize("make_sender", _NOT_SIGNED_IN.values(), ids=_NOT_SIGNED_IN.keys())
async def test_a_chunked_body_over_the_signed_out_cap_is_refused_as_it_arrives(make_sender):
    """A body with no declared length is counted while the route reads it, and needs a sign-in once past the cap"""
    with pytest.raises(HTTPException) as refusal:
        await _send_body(b"x" * (_SIGNED_OUT_CAP_BYTES + 1), chunked=True, sender=make_sender())

    assert refusal.value.status_code == 401


async def test_a_signed_in_chunked_body_over_the_cap_is_refused_as_it_arrives():
    """A body with no declared length is counted while the route reads it and cut off at the cap"""
    with pytest.raises(HTTPException) as refusal:
        await _send_body(b"x" * (_CAP_BYTES + 1), chunked=True, sender=[_signed_in()])

    assert refusal.value.status_code == 413


async def test_a_lying_declared_length_is_still_caught():
    """A body larger than the length it declares is refused on the running count"""
    headers = [(b"content-length", b"1")]
    messages = [{"type": "http.request", "body": b"x" * (_CAP_BYTES + 1), "more_body": False}]

    async def receive():
        """Deliver the oversized body the header understated"""
        return messages.pop(0)

    async def send(message):
        """Ignore the response"""

    with pytest.raises(HTTPException) as refusal:
        await _guard(_reading_app)(_scope(headers), receive, send)

    assert refusal.value.status_code == 413


async def test_a_route_that_ignores_its_body_is_never_counted():
    """Nothing is read on the guard's own initiative, which is what keeps a connection cheap

    An unread body is bounded by the server pausing the socket once nothing consumes it, so
    counting here would cost memory rather than save it
    """

    async def app(scope, receive, send):
        """Answer without ever reading the body, as a cookie-only route does"""
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    answered: list[dict] = []

    async def receive():
        """Never called, since neither the guard nor the app above reads"""
        raise AssertionError("the guard must not read a body the route ignores")

    async def send(message):
        """Record one response message"""
        answered.append(message)

    await _guard(app)(_scope([(b"transfer-encoding", b"chunked")]), receive, send)

    assert answered[0]["status"] == 204


@pytest.mark.parametrize("scope_type", ["lifespan", "websocket"])
async def test_non_http_traffic_is_untouched(scope_type):
    """Startup and websocket connections carry no body and go straight to the app"""
    seen: list[str] = []

    async def app(scope, receive, send):
        """Record the scope it was reached with"""
        seen.append(scope["type"])

    async def receive():
        """Never called"""
        raise AssertionError("the guard must not read a non-HTTP connection")

    async def send(message):
        """Never called"""

    await _guard(app)({"type": scope_type}, receive, send)

    assert seen == [scope_type]
