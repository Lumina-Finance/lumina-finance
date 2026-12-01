"""Schemas for asking whether an action is open to the signed-in user"""

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel


class ActionName(StrEnum):
    """The actions a page may ask about before the user presses their control

    Each is an action the server can refuse, so its control can say so first. An action joins the
    list together with the probe that answers for it, as the action status service describes
    """

    # Starting a sync of a linked bank account by hand
    SYNC_NOW = "sync_now"

    # Asking for a new email address on the account
    CHANGE_EMAIL = "change_email"

    # Opening an import run of a CSV, OFX or QIF file
    IMPORT_BANK_FILE = "import_bank_file"

    # Opening an import run that moves a user's data from another app
    IMPORT_MIGRATION = "import_migration"

    # Adding one transaction by hand
    ADD_TRANSACTION = "add_transaction"


class ActionStatusResponse(BaseModel):
    """Whether one action is open to the user, and when it is not, what to tell them"""

    open: bool

    # The sentence the server's refusal gives for the same action, shown as it is. None while open
    reason: str | None

    # When the action opens again, where that is known. None while open and when no time is known
    reopens_at: datetime | None


class ActionStatuses(BaseModel):
    """The answer for each action asked about"""

    actions: dict[ActionName, ActionStatusResponse]
