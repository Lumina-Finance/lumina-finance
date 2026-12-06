"""Profile deletion routes"""

from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import get_db, get_session_factory
from app.dependencies import get_current_user, get_user_who_may_cancel_deletion
from app.models.user import User
from app.routes.auth.cookie_helpers import clear_refresh_cookie, read_oidc_reauth_stepup_cookie
from app.routes.auth.token_helpers import authorize_sensitive_action
from app.schemas.auth import ProfileDeletionResponse, StepUpRequest, UserInfo
from app.services.data_export.archive import export_data_part, refuse_range_too_large
from app.services.data_export.date_range import ExportDateRange
from app.services.export_parts import EXPORT_PART_HEADER, part_response
from app.services.profile_deletion import cancel_profile_deletion, request_profile_deletion
from app.utils.date_window import WindowDate

router = APIRouter(prefix="/profile", tags=["auth"])


@router.post("/delete", response_model=ProfileDeletionResponse)
async def delete_profile_route(
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    session_factory: Annotated[async_sessionmaker[AsyncSession], Depends(get_session_factory)],
    data: StepUpRequest | None = None,
    oidc_reauth_stepup: Annotated[str | None, Depends(read_oidc_reauth_stepup_cookie)] = None,
):
    """Delete the authenticated user's profile and everything it holds, after step-up

    An account with a password steps up with it and any current second factor. A passwordless account
    instead presents the proof from a fresh provider reauth. Once the step-up passes, the user is
    signed out everywhere, the refresh cookie goes, and the data is deleted after the response, or once
    the waiting period set for deletions has passed

    Args:
        request: FastAPI request object
        response: FastAPI response object for clearing the refresh cookie and a spent proof cookie
        background_tasks: Runs the deletion once the response is out
        user: Authenticated user resolved from the access token
        db: Active database session
        session_factory: Opens the sessions the deletion runs in
        data: Password and a current factor, for an account that has a password
        oidc_reauth_stepup: Reauth proof cookie, for a passwordless account

    Returns:
        When the deletion is due, or None when the profile is being deleted at once

    Raises:
        HTTPException 401: The step-up is missing or fails
    """
    due_at = await authorize_sensitive_action(
        db,
        user,
        request,
        response,
        data,
        oidc_reauth_stepup,
        lambda: request_profile_deletion(db, user, background_tasks, session_factory),
    )
    clear_refresh_cookie(request, response)
    return ProfileDeletionResponse(deletion_due_at=due_at)


@router.post("/export", response_class=Response)
async def export_data_before_deleting_route(
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    data: StepUpRequest | None = None,
    oidc_reauth_stepup: Annotated[str | None, Depends(read_oidc_reauth_stepup_cookie)] = None,
    from_date: Annotated[WindowDate | None, Query()] = None,
    to_date: Annotated[WindowDate | None, Query()] = None,
    part: Annotated[str | None, Header(alias=EXPORT_PART_HEADER)] = None,
):
    """Answer one part of a ZIP of what the user owns in a date range, as the copy offered before deleting a profile, after step-up

    The step-up is the one the deletion asks for, spent by the first part alone, so the deletion that
    follows asks again. A later part carries the token the part before answered with, which only this
    user's export can have been given. The installed allowance check is never asked about this export,
    since a user leaving must always be able to take their data

    Args:
        request: FastAPI request object
        response: FastAPI response object for clearing a spent proof cookie
        user: Authenticated user resolved from the access token
        db: Active database session
        data: Password and a current factor, for an account that has a password, sent with the first part
        oidc_reauth_stepup: Reauth proof cookie, for a passwordless account
        from_date: Optional inclusive first day of the dated rows, or none to start with the earliest
        to_date: Optional inclusive last day of the dated rows, or none to end with the latest
        part: The token the previous part answered with, absent for the first part, sent with the same range

    Returns:
        A part of the ZIP download, with its place and the token for the next part, or the mark of the last part

    Raises:
        HTTPException 401: The step-up is missing or fails on the first part
        HTTPException: Raised with 422 for a start after the end, or for a range holding more rows
            than the install's export ceiling allows
        HTTPException 409: The user's data changed since the first part
        HTTPException 410: The token is not this export's to continue or has expired
    """
    date_range = ExportDateRange(start=from_date, end=to_date)
    if part is not None:
        return part_response(await export_data_part(db, user, date_range, leaving=True, part=part))
    # A password account's range is refused for its size before the check, so no code is spent on it. A provider
    # proof is spent whatever the outcome, so a passwordless account's range is checked inside the export
    if data is not None:
        await refuse_range_too_large(db, user.id, date_range)
    export = await authorize_sensitive_action(
        db, user, request, response, data, oidc_reauth_stepup, lambda: export_data_part(db, user, date_range, leaving=True, part=None)
    )
    download = part_response(export)

    # A response built here carries none of the headers set on the injected one, so the spent proof's removal is copied over
    for cookie in response.headers.getlist("set-cookie"):
        download.headers.append("set-cookie", cookie)
    return download


@router.post("/delete/cancel", response_model=UserInfo)
async def cancel_profile_deletion_route(
    user: Annotated[User, Depends(get_user_who_may_cancel_deletion)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Cancel the deletion of the authenticated user's profile while it is still waiting

    The only route a profile waiting to be deleted can reach. It needs no new password, since a session
    of a waiting profile can only come from a sign-in made after the deletion was requested. A session
    that outlives the due time reaches it too, and is told why the cancel came too late. A profile with
    no mark is answered with the user and left as it is

    Args:
        user: Authenticated user, let through when the profile is marked with a due time
        db: Active database session

    Returns:
        The user's info, with no deletion due

    Raises:
        HTTPException 403: The profile is marked with no due time, so it goes at once
        HTTPException 409: The deletion has begun, so it can no longer be cancelled
    """
    return await cancel_profile_deletion(db, user)
