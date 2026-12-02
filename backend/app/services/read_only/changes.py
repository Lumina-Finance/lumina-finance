"""Refusing a read-only user's requests that would change their data

Every route a signed-in user reaches through get_current_user passes here, so a route that writes is
refused for a read-only user unless it is listed below, and a route added later is refused without
anyone listing it
"""

import hashlib
import logging
import uuid

from fastapi import HTTPException, Request, status

from app.read_only_hook import ReadOnly, find_read_only
from app.route_table import full_path_template

logger = logging.getLogger(__name__)

# The sentence a refused change answers with, shown where the screen shows a refused save
READ_ONLY_DETAIL = "This change wasn't saved. Your data is read-only"

# Methods that only read. A read-only user may always send them
_READING_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

# Sign-out, session renewal, password, two-factor, passkeys, sign-in providers, email change and
# deleting the profile all live here, so read only never locks anyone out of their own security
_SECURITY_ROUTE_PREFIX = "/auth/"

# Routes that write by method but change none of the user's financial data, each with its reason
ALLOWED_CHANGES: frozenset[tuple[str, str]] = frozenset(
    {
        # Exporting the user's transactions only reads them
        ("POST", "/transactions/export"),
        # Lookups sent as POST for the size of what they carry. They save nothing
        ("POST", "/merchants/name-matches"),
        ("POST", "/tags/name-matches"),
        ("POST", "/import-rules/matches"),
        ("POST", "/transactions/import/held-bank-transactions"),
        # Hiding a bank link's reminder saves only that it was closed and changes none of the financial data, so a
        # reminder can always be closed
        ("POST", "/accounts/{account_id}/bank-link/history-reminder/dismiss"),
        ("POST", "/accounts/{account_id}/bank-link/cut-off-day/dismiss"),
        # The profile, whose name, picture and date format a read-only user may change. The fields that
        # change what the data shows are refused in update_user_profile
        ("PATCH", "/me"),
    }
)

# Hex digits of the digest the browser compares, so a clash between two different answers is vanishingly unlikely
TOKEN_LENGTH = 16


def _is_allowed_change(method: str, route: str) -> bool:
    """Return whether a writing request a read-only user sends goes through, by its method and the matched route's full template"""
    return route.startswith(_SECURITY_ROUTE_PREFIX) or (method, route) in ALLOWED_CHANGES


def read_only_refusal() -> HTTPException:
    """Return the 403 that answers a read-only user's change"""
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=READ_ONLY_DETAIL)


async def refuse_read_only_change(request: Request, user_id: uuid.UUID) -> None:
    """Refuse a read-only user's request that would change their data

    The check is asked only for a request that is not listed as allowed, so reading never waits on it

    Args:
        request: The request being answered, after its route has matched
        user_id: The signed-in user

    Raises:
        HTTPException 403: The installed check says the user is read only
    """
    # A read goes through before its route is looked up, so reading never depends on the route table
    if request.method in _READING_METHODS:
        return
    if _is_allowed_change(request.method, full_path_template(request.scope["app"], request.scope["route"])):
        return
    if await find_read_only(user_id) is not None:
        raise read_only_refusal()


async def find_read_only_for_display(user_id: uuid.UUID) -> ReadOnly | None:
    """Return the check's answer for the profile and the cache status, or None when the check fails

    A check that raises here is logged and read as no answer, so a failing check never stops the app
    from loading. Changes still ask it and fail, so nothing is let through

    Args:
        user_id: The signed-in user
    """
    try:
        return await find_read_only(user_id)
    except Exception:
        # Best effort: the profile and cache status load every page, while each change asks the check again
        logger.exception("The read-only check failed while loading the profile of user %s", user_id)
        return None


def read_only_token(answer: ReadOnly | None) -> str | None:
    """Return a short digest of the answer, or None when the user is not read only, so the browser refetches the profile when it changes"""
    if answer is None:
        return None
    text = "\n".join((answer.title, answer.reason, answer.link_label or "", answer.link_url or ""))
    return hashlib.sha256(text.encode()).hexdigest()[:TOKEN_LENGTH]
