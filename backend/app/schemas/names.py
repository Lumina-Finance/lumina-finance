"""Shared handling for the names a user gives a record"""

import re
from typing import Annotated, Any

from pydantic import AfterValidator, BeforeValidator

# Characters a person's name never holds: the control characters, and the marks that reverse or isolate the
# direction of the text after them. Such a mark could make a name in an email or on a screen read as something else
UNSAFE_PERSON_NAME_CHARACTERS = re.compile(
    r"[\x00-\x1f\x7f-\x9f\N{LEFT-TO-RIGHT EMBEDDING}-\N{RIGHT-TO-LEFT OVERRIDE}\N{LEFT-TO-RIGHT ISOLATE}-\N{POP DIRECTIONAL ISOLATE}]"
)


def _trim_name(value: Any) -> Any:
    """Trim surrounding spaces from a name on the way in

    Args:
        value: Field value as it arrived in the request body

    Returns:
        The name without surrounding spaces, or the value unchanged when it is not text, which
        leaves the field's own type check to refuse it
    """
    return value.strip() if isinstance(value, str) else value


# A name the user chose, stored without surrounding spaces. Two names differing only in those
# spaces would otherwise both be storable while the routes and the unique indexes, which compare
# the trimmed name, read them as one. Trimming here also runs before the length check, so a name
# of nothing but spaces is refused rather than stored empty
TrimmedName = Annotated[str, BeforeValidator(_trim_name)]

# Line breaks, tabs and the other characters that control how text is shown rather than being part of it
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f-\x9f\N{LINE SEPARATOR}\N{PARAGRAPH SEPARATOR}]")


def put_on_one_line(value: str) -> str:
    """Return a name with each control character in it as a space, since an account's name goes into emails and a server's log"""
    return _CONTROL_CHARACTERS.sub(" ", value)


# An account's name. A line break or tab pasted into it becomes a space rather than a refusal, so an
# account stored with one before still saves
AccountName = Annotated[str, AfterValidator(put_on_one_line)]
