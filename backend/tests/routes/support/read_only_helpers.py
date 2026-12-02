"""Installing a read-only check, as code built on the app would, whose answer a test can change between requests"""

import uuid
from dataclasses import dataclass, field

from app.read_only_hook import ReadOnly, set_read_only_check

# The answer a read-only check gives in these tests, with a link
READ_ONLY = ReadOnly(
    title="Your data is read-only",
    reason="Your data stays readable while this is sorted out",
    link_label="See what to do",
    link_url="https://example.com/help",
)


@dataclass
class ReadOnlyCheck:
    """An installed check answering `answer` for the users in `read_only_users`, and None for everyone else

    Attributes:
        answer: What a read-only user gets, changed by a test to change or lift it
        read_only_users: The users the check marks read only
        asked: The user ids the check is asked about, filled as they come in
    """

    answer: ReadOnly | None = READ_ONLY
    read_only_users: set[uuid.UUID] = field(default_factory=set)
    asked: list[uuid.UUID] = field(default_factory=list)

    async def __call__(self, user_id: uuid.UUID) -> ReadOnly | None:
        """Answer for one user"""
        self.asked.append(user_id)
        return self.answer if user_id in self.read_only_users else None


def install_read_only_check(*user_ids: uuid.UUID) -> ReadOnlyCheck:
    """Install a check marking the given users read only, and return it so a test can change or lift its answer"""
    check = ReadOnlyCheck(read_only_users=set(user_ids))
    set_read_only_check(check)
    return check
