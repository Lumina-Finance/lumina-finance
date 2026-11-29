"""The profile a provider sign-up sends with its onboarding token, whose names travel in the emailed link"""

import pytest
from pydantic import ValidationError

from app.schemas.auth import OidcSignupRequest

PROFILE = {"onboarding_token": "token", "tz": "America/Toronto", "base_currency": "CAD"}


@pytest.mark.parametrize(
    "name",
    ["Ad\x00a", "Ad\x85a", "Ad\N{RIGHT-TO-LEFT OVERRIDE}a", "Ad\N{LEFT-TO-RIGHT ISOLATE}a"],
    ids=["control character", "C1 control", "direction override", "direction isolate"],
)
@pytest.mark.parametrize(("field", "label"), [("first_name", "First name"), ("last_name", "Last name")])
def test_a_name_holding_a_character_no_name_has_is_refused(name, field, label):
    """A control character or a direction mark could make the name in the email read as something else"""
    with pytest.raises(ValidationError, match=f"{label} contains a character that can't be used in a name"):
        OidcSignupRequest(**{"first_name": "Ada", **PROFILE, field: name})


def test_names_in_any_script_are_taken_and_a_missing_last_name_is_none():
    """Only those characters are refused, so names written right to left or with accents pass"""
    request = OidcSignupRequest(first_name=" Zoë ", last_name="\N{HEBREW LETTER ALEF}\N{HEBREW LETTER BET}", **PROFILE)

    assert (request.first_name, request.last_name) == ("Zoë", "\N{HEBREW LETTER ALEF}\N{HEBREW LETTER BET}")
    assert OidcSignupRequest(first_name="Ada", **PROFILE).last_name is None
