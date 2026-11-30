"""Whether an action is open to the signed-in user, asked before its control is pressed"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.action_status import ActionName, ActionStatuses
from app.services.action_status import read_action_statuses

router = APIRouter(prefix="/me/action-status", tags=["me"])

# Room for every action to be asked about with a few repeated, so a question stays small however it is built
MAX_ACTIONS_ASKED = 20


@router.get("", response_model=ActionStatuses)
async def get_action_status(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    action: Annotated[list[ActionName], Query(min_length=1, max_length=MAX_ACTIONS_ASKED)],
):
    """Return whether each action asked about is open to the user, and the refusal's sentence for each that is not

    Asking changes nothing and counts nothing, so it never uses up any part of a limit. The sentence is
    the one the server's refusal of the same action gives, word for word

    Args:
        user: The signed-in user
        db: The user's session, which the probes only read through
        action: The actions asked about, repeated for each
    """
    return ActionStatuses(actions=await read_action_statuses(db, user, action))
