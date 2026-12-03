"""A place for code that acts when an account is created to plug in

Code registers an observer with observe_account_creations. Once an account is saved, each observer is
called once with an AccountCreation, by whichever sign-up path made the account. The call follows the
commit in the same process, so a restart between the two loses the call, and an observer that must
never miss an account also looks for users it has no record of. The creation holds the address, so an
observer must never write it whole to a log
"""

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AccountCreation:
    """What an observer is told about a new account

    Attributes:
        user_id: The new account's stable identifier
        email: Address the account has, as it is stored
    """

    user_id: uuid.UUID
    email: str


AccountCreationObserver = Callable[[AccountCreation], None]

_observers: list[AccountCreationObserver] = []


def observe_account_creations(observer: AccountCreationObserver) -> None:
    """Call the observer every time an account is created

    Args:
        observer: Function taking the creation. It runs on the request that created the account, so it
            must return quickly, and an error it raises is logged by its class and does not reach the request
    """
    _observers.append(observer)


def notify_account_creation(creation: AccountCreation) -> None:
    """Tell every observer about a saved account, whatever one of them does

    Args:
        creation: The account that was just committed
    """
    for observer in tuple(_observers):
        try:
            observer(creation)
        except Exception as error:
            # Best-effort boundary: the account is already saved, so one observer failing must neither fail
            # the request nor keep the others from hearing of it. Only the class is logged, since the error
            # text may quote an address
            logger.warning("An account creation observer failed: %s", type(error).__name__)
