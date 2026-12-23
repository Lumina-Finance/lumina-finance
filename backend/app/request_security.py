"""Request body size guard middleware"""

import re
from collections.abc import Callable
from functools import cache, partial

import jwt
from fastapi import HTTPException, status
from fastapi.security.utils import get_authorization_scheme_param
from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse

from app.services.auth.tokens import decode_access_token

# Every sign-in route lives under this prefix, the passkey, provider and native app routes included
_SIGN_IN_PREFIX = "/auth/"

# The one sign-in route whose answer is a public image rather than an account's own data
_PROVIDER_LOGO_PATH = re.compile(r"/auth/oidc/providers/[^/]+/logo")

# 5 MiB. An import goes in parts of at most 750 KiB, so the app's largest request stays well under
# it. The rest of the limit is room for any other request to grow
MAX_REQUEST_BODY_BYTES = 5 * 1024 * 1024

# 64 KiB, for a request with no valid sign-in. A body is read and parsed before its route checks who
# sent it, so a large one is taken only from someone signed in. The largest body a signed-out request
# needs is the few KiB of a passkey's answer
MAX_SIGNED_OUT_BODY_BYTES = 64 * 1024


class RequestBodySizeLimitMiddleware:
    """Refuse a request body larger than its sender may send

    A declared length over the limit is refused before the route runs and before a byte is
    read. Anything else is counted as the route pulls it, rather than being read here, so
    an unauthenticated connection costs no more than the server already holds for it. A
    route that never reads its body is never counted, which the server bounds on its own
    by pausing the socket once nothing is consuming
    """

    def __init__(
        self,
        app,
        max_body_bytes: int = MAX_REQUEST_BODY_BYTES,
        max_signed_out_body_bytes: int = MAX_SIGNED_OUT_BODY_BYTES,
    ) -> None:
        """Wrap an ASGI app, refusing a request body larger than the given limits

        Args:
            app: ASGI application this wraps
            max_body_bytes: Largest request body accepted with a valid sign-in
            max_signed_out_body_bytes: Largest request body accepted without one
        """
        self.app = app
        self.max_body_bytes = max_body_bytes
        self.max_signed_out_body_bytes = max_signed_out_body_bytes

    async def __call__(self, scope, receive, send) -> None:
        """Refuse an oversized body, otherwise run the app over a counted one"""
        # Lifespan and websocket traffic carry no request body to count
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # Checking a token's signature is slow beside counting bytes, so one answer serves the whole
        # request, however many pieces the body arrives in
        has_valid_sign_in = cache(partial(_has_valid_sign_in, Headers(scope=scope).get("Authorization")))

        refusal = self._find_refusal(_declared_body_length(scope) or 0, has_valid_sign_in)
        if refusal is not None:
            # No route has started yet, so the answer is written here rather than raised
            answer = JSONResponse({"detail": refusal.detail}, refusal.status_code, refusal.headers)
            await answer(scope, receive, send)
            return

        await self.app(scope, self._counting_receive(receive, has_valid_sign_in), send)

    def _find_refusal(self, body_bytes: int, has_valid_sign_in: Callable[[], bool]) -> HTTPException | None:
        """Return the refusal of a body of this size, or None when its sender may send it

        A request with no valid sign-in is told so with the challenge an expired access token gets,
        so the app renews the sign-in and sends the request again

        Args:
            body_bytes: The size of the body, or of what has arrived of it
            has_valid_sign_in: Says whether the request carries a valid sign-in, asked only of a large body

        Returns:
            The refusal, or None
        """
        if body_bytes > self.max_body_bytes:
            return HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Request body is too large")
        if body_bytes > self.max_signed_out_body_bytes and not has_valid_sign_in():
            return HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                "Please sign in to send a request this large",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return None

    def _counting_receive(self, receive, has_valid_sign_in: Callable[[], bool]):
        """Return a receive callable refusing the body once it passes its limit

        The refusal is raised rather than written, because the route is already running and
        waiting on this call. FastAPI re-raises an HTTPException out of its body parsing, so it
        is rendered as the same answer by the handler every other one goes through

        Args:
            receive: The server's receive
            has_valid_sign_in: Says whether the request carries a valid sign-in

        Returns:
            An ASGI receive callable
        """
        counted = 0

        async def counting_receive():
            """Pass the next message through, counting the body as it goes"""
            nonlocal counted
            message = await receive()
            if message["type"] == "http.request":
                counted += len(message.get("body", b""))
                refusal = self._find_refusal(counted, has_valid_sign_in)
                if refusal is not None:
                    raise refusal
            return message

        return counting_receive


def _has_valid_sign_in(authorization: str | None) -> bool:
    """Say whether a request carries an access token this app signed and that hasn't expired

    The token's session is left to the route, since looking it up takes the database. A token whose
    session has ended still passes until it expires, and the route then refuses it

    Args:
        authorization: The request's Authorization header, or None without one

    Returns:
        Whether the header holds a valid access token
    """
    scheme, token = get_authorization_scheme_param(authorization)
    if scheme.lower() != "bearer":
        return False
    try:
        decode_access_token(token)
    except jwt.PyJWTError, RecursionError:
        # A made-up token can nest its header past what the JSON parser can follow
        return False
    return True


def _declared_body_length(scope) -> int | None:
    """Return the body length the request declares, or None when it declares none

    A length that will not parse reads as undeclared, leaving the running count to decide
    rather than letting a malformed header skip the guard

    Args:
        scope: ASGI connection scope

    Returns:
        The declared length, or None
    """
    for name, value in scope["headers"]:
        if name == b"content-length":
            return int(value) if value.isdigit() else None
    return None


def _is_served_logo(path: str, status: int) -> bool:
    """Say whether an answer is a sign-in provider's logo image, which holds nothing private and caches for good"""
    return status == 200 and _PROVIDER_LOGO_PATH.fullmatch(path) is not None


class SignInNoStoreMiddleware:
    """Tell every cache not to store an answer from the sign-in routes

    Those answers carry sessions, recovery codes, ceremony options and account details, so a shared
    or browser cache must never keep one. The header is set on every answer under the prefix, a
    redirect or a refusal included, which a per-route header would leave to each new route to remember.
    The one exception is a provider's logo image, which the route caches for good under a versioned address
    """

    def __init__(self, app) -> None:
        """Wrap an ASGI app, marking the answers of the sign-in routes as uncacheable

        Args:
            app: ASGI application this wraps
        """
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        """Add the header to the start of each response under the sign-in prefix"""
        if scope["type"] != "http" or not scope["path"].startswith(_SIGN_IN_PREFIX):
            await self.app(scope, receive, send)
            return

        async def send_without_caching(message) -> None:
            """Set the header as the response starts, over any value a route chose, except on a served logo"""
            if message["type"] == "http.response.start" and not _is_served_logo(scope["path"], message["status"]):
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_without_caching)
