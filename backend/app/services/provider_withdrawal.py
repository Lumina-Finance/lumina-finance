"""Acting on a sign-in provider withdrawing a person's access

Kept outside the auth services, since it hands an account to profile deletion and profile deletion
already reaches into the auth services to end sessions
"""

import uuid

from fastapi import BackgroundTasks
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.oidc import OidcIdentity
from app.models.user import User
from app.services.auth.oidc_login import delete_identity, other_ways_in
from app.services.auth.sessions import delete_sessions_through_link, lock_user_for_session_changes
from app.services.profile_deletion import request_profile_deletion


async def end_withdrawn_access(
    db: AsyncSession,
    user_id: uuid.UUID,
    identity_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Act on a provider withdrawing a person's access, as one unit of work under the user's row

    An account with a password, a passkey or another link that can sign in loses only the withdrawn link and
    the sessions that signed in through it, whether or not its profile is marked for deletion. The provider
    already withdrew the access, so the unlink check isn't asked. An account whose only way in was that link
    goes through the same deletion its owner's Delete profile starts, waiting the time set for every deletion,
    none by default. A profile already marked keeps its due time. Deciding and acting under the user's row
    means two devices refused at once never both act

    Args:
        db: Active database session, acting as the user
        user_id: User whose link the provider withdrew
        identity_id: The withdrawn link
        background_tasks: Runs the deletion, or the email of its date, once the answer is out
        session_factory: Opens the sessions the deletion runs in
    """
    await lock_user_for_session_changes(db, user_id)
    user = await db.get(User, user_id, populate_existing=True)
    other_identity_count, has_another_way_in = await other_ways_in(db, user_id, identity_id)
    # The link is read again under the lock, since the person may have removed it meanwhile
    identity = await db.get(OidcIdentity, identity_id, populate_existing=True)
    if user is not None and has_another_way_in:
        if identity is not None:
            await delete_sessions_through_link(db, user_id, identity_id)
            await delete_identity(db, user_id, identity, other_identity_count)
        await db.commit()
    elif user is not None and user.deletion_requested_at is None:
        await request_profile_deletion(db, user, background_tasks, session_factory)
    else:
        await db.commit()
