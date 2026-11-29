"""Reading the answer a provider posts to the form callback, the name it may send, and the redirect that carries the rest on"""

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlencode

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.oidc import OIDC_RESPONSE_MODE_FORM_POST
from app.config.runtime import APP_URL
from app.models.oidc import OidcAuthorizationRequest, OidcProvider
from app.schemas.names import UNSAFE_PERSON_NAME_CHARACTERS
from app.services.auth.oidc_login import OIDC_PURPOSE_LOGIN, OIDC_REDIRECT_PATH
from app.services.auth.sign_in_providers import definition_for
from app.services.auth.token_hashing import hash_token

# The answer is a few short fields, so a post with many more is not a provider's
_MAX_FORM_FIELDS = 20

# Longest code, state or error read, so a post can't make the redirect carry an arbitrary payload
_MAX_FIELD_LENGTH = 2048

# The width of the name columns on a roundtrip row
_NAME_MAX_LENGTH = 256

# The error codes of RFC 6749 and OpenID Connect. The sign-in page shows the error it is given, so only a
# known code goes into the redirect, and any other becomes a refusal, never a provider's or a sender's own text
_ERROR_CODES = frozenset(
    {
        "invalid_request",
        "unauthorized_client",
        "access_denied",
        "unsupported_response_type",
        "invalid_scope",
        "server_error",
        "temporarily_unavailable",
        "interaction_required",
        "login_required",
        "account_selection_required",
        "consent_required",
    }
)
_UNKNOWN_ERROR_CODE = "access_denied"


@dataclass(frozen=True)
class FormCallback:
    """The fields of a provider's posted answer the sign-in uses"""

    code: str | None
    state: str | None
    error: str | None
    user: str | None

    def redirect_url(self) -> str:
        """Return the sign-in page's callback URL carrying the code and state, or the error"""
        parameters = {"code": self.code, "state": self.state, "error": self.error}
        query = urlencode({name: value for name, value in parameters.items() if value})
        return f"{APP_URL}{OIDC_REDIRECT_PATH}?{query}" if query else f"{APP_URL}{OIDC_REDIRECT_PATH}"


def parse_form_callback(body: bytes) -> FormCallback:
    """Read a posted answer, taking no more than the first value of each field

    Args:
        body: The posted form as the provider sent it

    Returns:
        The answer's fields, each None when it was missing or too long, and the error a known code
    """
    try:
        fields = parse_qs(body.decode("utf-8", errors="replace"), max_num_fields=_MAX_FORM_FIELDS)
    except ValueError:
        fields = {}

    def first(name: str) -> str | None:
        """Return a field's first value, or None when it is missing or too long"""
        value = (fields.get(name) or [None])[0]
        return value if value and len(value) <= _MAX_FIELD_LENGTH else None

    error = first("error")
    if error is not None and error not in _ERROR_CODES:
        error = _UNKNOWN_ERROR_CODE
    return FormCallback(code=first("code"), state=first("state"), error=error, user=first("user"))


def _clean_name(value: object) -> str | None:
    """Return a posted name trimmed and cut to its column, or None when it is not text the columns can hold"""
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not name or UNSAFE_PERSON_NAME_CHARACTERS.search(name):
        return None
    try:
        name.encode("utf-8")
    except UnicodeEncodeError:
        return None
    return name[:_NAME_MAX_LENGTH]


def _read_sent_name(user: str | None) -> tuple[str | None, str | None]:
    """Return the first and last name in the `user` field a provider posts on a first authorization"""
    if user is None:
        return None, None
    try:
        details = json.loads(user)
    except ValueError:
        return None, None
    name = details.get("name") if isinstance(details, dict) else None
    if not isinstance(name, dict):
        return None, None
    return _clean_name(name.get("firstName")), _clean_name(name.get("lastName"))


async def record_sent_name(db: AsyncSession, state: str, user: str | None) -> None:
    """Keep the name a provider posted on the live sign-in roundtrip it belongs to, so the profile form can offer it

    Only a sign-in roundtrip of a provider that posts its answer takes a name, only while it has none, and
    nothing is kept for a state that matches no roundtrip

    Args:
        db: Active database session
        state: State value the provider echoed back
        user: The posted `user` field, JSON holding the name
    """
    first_name, last_name = _read_sent_name(user)
    if first_name is None and last_name is None:
        return

    result = await db.execute(
        select(OidcAuthorizationRequest).where(
            OidcAuthorizationRequest.state_hash == hash_token(state),
            OidcAuthorizationRequest.purpose == OIDC_PURPOSE_LOGIN,
            OidcAuthorizationRequest.expires_at > datetime.now(UTC),
        )
    )
    request_row = result.scalar_one_or_none()
    if request_row is None or request_row.first_name is not None or request_row.last_name is not None:
        return

    provider = await db.get(OidcProvider, request_row.provider_id)
    definition = definition_for(provider) if provider is not None else None
    if definition is None or definition.response_mode != OIDC_RESPONSE_MODE_FORM_POST:
        return

    request_row.first_name = first_name
    request_row.last_name = last_name
    await db.commit()


async def take_form_callback(db: AsyncSession, body: bytes) -> str:
    """Keep the name a posted answer carries and return the page URL the browser is sent on to

    Args:
        db: Active database session
        body: The posted form as the provider sent it

    Returns:
        The sign-in page's callback URL, the same whether or not the answer matches a roundtrip
    """
    form = parse_form_callback(body)
    if form.state and form.code:
        await record_sent_name(db, form.state, form.user)
    return form.redirect_url()
