"""Passing on what a bank provider said about a problem, in the one form every provider shares

An adapter hands over the provider's message as it was sent. The failure's reason then names the
provider and quotes the message, so on every screen and in every email the user can tell the
provider's words from the app's. A provider that sent no message leaves the adapter's own sentence
"""

import re
from collections.abc import Collection

import httpx

from app.services.bank_sync.providers.contract import MAX_ERROR_REASON_LENGTH, ProviderError, ProviderErrorKind

_REPORTED = 'Reported by {provider}: "{message}"'

# A full address. It may carry a credential before its host or after it
_ADDRESS = re.compile(r"https?://(?:[^\s/?#]*@)?([^\s/?#@:]+)(\S*)", re.IGNORECASE)

# What may close the sentence an address stands in, so it isn't part of the address
_CLOSING_MARKS = ".,;:!?)\"'"


def _host_of(address: re.Match[str]) -> str:
    """Return an address cut to its host, with the closing marks after it kept"""
    host, rest = address.groups()
    return host + rest[len(rest.rstrip(_CLOSING_MARKS)) :]


def reported_error(
    kind: ProviderErrorKind, provider_name: str, message: str | None, *, otherwise: str, secrets: Collection[str] = ()
) -> ProviderError:
    """Return a failure in the provider's own words, or in the adapter's where it sent none that can be shown

    An address in the message is cut to its host. A message too long for the reason cap is cut
    inside the quotation marks, so the closing one stays

    Args:
        kind: What the failure is
        provider_name: The provider the message is from, as the user knows it
        message: The message as the provider sent it, or None
        otherwise: The adapter's own sentence for the failure
        secrets: The credentials the request carried. A message repeating one is never shown
    """
    text = " ".join((message or "").split())
    if not text or any(secret in text for secret in secrets if secret):
        return ProviderError(kind, otherwise)
    text = _ADDRESS.sub(_host_of, text)
    room = MAX_ERROR_REASON_LENGTH - len(_REPORTED.format(provider=provider_name, message=""))
    if len(text) > room:
        text = text[: room - 1] + "…"
    return ProviderError(kind, _REPORTED.format(provider=provider_name, message=text), is_quoted=True)


def read_message(response: httpx.Response) -> str | None:
    """Return the message in a provider's JSON error answer, or None when it holds none, as an HTML page does"""
    try:
        body = response.json()
    except ValueError:
        return None
    message = body.get("message") if isinstance(body, dict) else None
    return message if isinstance(message, str) else None


def as_sentence(reason: str) -> str:
    """Return a failure's reason ready for another sentence to follow, since the words quoted in it may already end one"""
    return reason if reason.removesuffix('"').endswith((".", "!", "?", "…")) else f"{reason}."
