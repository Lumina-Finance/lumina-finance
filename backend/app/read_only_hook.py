"""A supported point to put one signed-in user's whole app in read only

Code built on the app installs one check with set_read_only_check. The app asks it before a signed-in
user's request that would change their data, and refuses the request when the check answers with a
ReadOnly. The profile carries the answer, so the browser shows its title, reason and link on every page.
With no check installed, nobody is read only
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

# The address schemes a link may use, so the browser is never handed a script address to open
_LINK_SCHEMES = ("https://", "http://")


@dataclass(frozen=True)
class ReadOnly:
    """A check's answer that a user is read only

    Attributes:
        title: The notice's first line, shown as it is, so each cause of read only can name itself
        reason: The sentence the user reads under the notice's title, shown as it is
        link_label: The words of the notice's link, or None for no link
        link_url: Where the link goes, an http or https address, or None for no link

    Raises:
        ValueError: The title or reason is blank, only one of link_label and link_url is given, or link_url
            is not an http or https address
    """

    title: str
    reason: str
    link_label: str | None = None
    link_url: str | None = None

    def __post_init__(self) -> None:
        """Refuse a blank title or reason, a link missing its label or address, or one the browser would run rather than open"""
        if not self.title.strip() or not self.reason.strip():
            raise ValueError("A read-only notice needs a title and a reason")
        if (self.link_label is None) != (self.link_url is None):
            raise ValueError("A read-only link needs both its label and its address")
        if self.link_url is not None and not self.link_url.lower().startswith(_LINK_SCHEMES):
            raise ValueError("A read-only link's address must start with https:// or http://")


ReadOnlyCheck = Callable[[uuid.UUID], Awaitable[ReadOnly | None]]

_check: ReadOnlyCheck | None = None


def set_read_only_check(check: ReadOnlyCheck) -> None:
    """Install the check asked whether a signed-in user is read only, replacing any installed before

    Args:
        check: Async function taking the user's id and returning None when the user may change
            their data, or a ReadOnly when they may only read it. It is asked again on each request
            it matters to, so a changed answer applies from the user's next request. An error it
            raises fails a request that would change data, as any server fault does. It runs inside
            the request, so it must return quickly and put its own time limit on anything it waits for
    """
    global _check
    _check = check


async def find_read_only(user_id: uuid.UUID) -> ReadOnly | None:
    """Ask the installed check, and return its answer, or None when none is installed

    Args:
        user_id: The signed-in user

    Raises:
        TypeError: The check answered with something other than None or a ReadOnly
    """
    check = _check
    if check is None:
        return None

    # An error the check raises is left to propagate, so a check that fails never lets a change through
    answer = await check(user_id)
    if answer is not None and not isinstance(answer, ReadOnly):
        raise TypeError(f"The read-only check answered with a value of type {type(answer).__name__}, not None or a ReadOnly")
    return answer
