"""Account creation observer tests calling the hook directly, for what a route test cannot set up"""

import logging
import uuid

from app.account_creation_hook import AccountCreation, notify_account_creation, observe_account_creations

_CREATION = AccountCreation(user_id=uuid.uuid4(), email="new.address@example.com")


def test_notify_with_a_failing_observer_still_reaches_the_observers_after_it(account_creations, caplog):
    """One broken observer does not keep the observers added after it from hearing of the account, and only its error's class is logged"""

    def broken(creation: AccountCreation) -> None:
        raise ValueError(f"cannot reach {creation.email}")

    observe_account_creations(broken)
    later: list[AccountCreation] = []
    observe_account_creations(later.append)

    with caplog.at_level(logging.WARNING, logger="app.account_creation_hook"):
        notify_account_creation(_CREATION)

    assert account_creations == [_CREATION]
    assert later == [_CREATION]
    assert "ValueError" in caplog.text
    assert _CREATION.email not in caplog.text
