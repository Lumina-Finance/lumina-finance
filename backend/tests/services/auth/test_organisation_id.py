"""The organisation a verified token places a user in is read only from the claim a provider names"""

import pytest

from app.config.oidc import SignInProvider
from app.services.auth.oidc_login import organisation_id_from


def _provider(organisation_claim: str | None) -> SignInProvider:
    """Return the made-up provider, naming the claim to read or none"""
    return SignInProvider(
        slug="example",
        display_name="Example",
        issuer="https://id.example.test",
        client_id="client",
        client_secret="secret",
        organisation_claim=organisation_claim,
    )


@pytest.mark.parametrize(
    ("claim", "claims", "expected"),
    [
        ("org", {"org": "example.test"}, "example.test"),
        ("org", {"org": "  example.test "}, "example.test"),
        ("org", {}, None),
        ("org", {"org": ""}, None),
        ("org", {"org": "   "}, None),
        ("org", {"org": 7}, None),
        ("org", {"org": ["example.test"]}, None),
        ("org", {"org": "o" * 255}, "o" * 255),
        ("org", {"org": "o" * 256}, None),
        ("org", {"other": "example.test"}, None),
        (None, {"org": "example.test"}, None),
    ],
    ids=[
        "named",
        "trimmed",
        "absent",
        "empty",
        "blank",
        "number",
        "list",
        "longest",
        "too long",
        "another claim",
        "no claim named",
    ],
)
def test_the_organisation_is_the_text_of_the_claim_the_provider_names(claim, claims, expected):
    """Only non-empty text of at most the column's length in the named claim counts, and a provider naming none stores none"""
    assert organisation_id_from(claims, _provider(claim)) == expected
