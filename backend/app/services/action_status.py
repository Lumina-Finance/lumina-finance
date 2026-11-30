"""Answering whether an action is open to a user before they press its control

A control the server would refuse is greyed out with the refusal's sentence as its tooltip, so the
user learns why before pressing it. Each action has a probe that finds the refusal the action's own
route would give and returns it without raising, so the sentence a page shows and the sentence the
refusal carries come from one place: the route and the probe both call the function that finds it. A
probe only reads. Asking never counts an attempt, takes a lock or writes a row, so it never uses up
any part of a limit

To make another action askable, add it to ActionName and register its probe in PROBES. A limit that
reopens at a known time gives it as the refusal's reopens_at
"""

from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.user import User
from app.schemas.action_status import ActionName, ActionStatusResponse
from app.services.allowance.require import find_feature_refusal


@dataclass(frozen=True)
class ActionRefusal:
    """Why an action is closed to a user

    Attributes:
        reason: The sentence the user reads, the one the action's refusal gives
        reopens_at: When the action opens again, or None where no time is known
    """

    reason: str
    reopens_at: datetime | None = None


ActionProbe = Callable[[AsyncSession, User], Awaitable[ActionRefusal | None]]


async def _probe_sync_now(db: AsyncSession, user: User) -> ActionRefusal | None:
    """Find whether the installed check keeps the user from bank sync, as Sync now and linking are refused"""
    refusal = await find_feature_refusal(user.id, AllowanceKind.BANK_SYNC)
    return None if refusal is None else ActionRefusal(refusal.reason)


# Every action a page may ask about, each with the probe that answers for it
PROBES: dict[ActionName, ActionProbe] = {ActionName.SYNC_NOW: _probe_sync_now}


async def read_action_statuses(db: AsyncSession, user: User, names: Collection[ActionName]) -> dict[ActionName, ActionStatusResponse]:
    """Return whether each action asked about is open to the user

    Args:
        db: The user's session, which a probe only reads through
        user: The signed-in user
        names: The actions asked about
    """
    statuses: dict[ActionName, ActionStatusResponse] = {}
    for name in dict.fromkeys(names):
        refusal = await PROBES[name](db, user)
        statuses[name] = ActionStatusResponse(
            open=refusal is None,
            reason=None if refusal is None else refusal.reason,
            reopens_at=None if refusal is None else refusal.reopens_at,
        )
    return statuses
