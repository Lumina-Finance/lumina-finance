"""Cache state update service"""

import uuid
from collections.abc import Iterable

import sqlalchemy as sa
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import current_session_id_ctx
from app.db.rls.functions import BUMP_GROUP_MEMBER_CACHE, MARK_ACCOUNTS_CHANGED, MARK_BASE_BUDGETS_CHANGED
from app.models.cache_state import GroupCacheState, SharedCacheState, UserCacheState


async def mark_user_cache_changed(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Record a personal-scope app-data change

    Args:
        db: Active database session
        user_id: User scope that changed

    Returns:
        None
    """
    await _upsert_cache_state(db, UserCacheState, "user_id", user_id)


async def mark_user_status_changed(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Record a change bank sync made to what a user's pages show, leaving their ledger as it was

    The pages read it as they read a data change, while the data marker an import's undo compares
    with stays where it was, so the import can still be undone

    Args:
        db: Active database session
        user_id: User whose pages should refresh

    Returns:
        None
    """
    changed_at = sa.func.clock_timestamp()
    stmt = insert(UserCacheState).values(user_id=user_id, status_changed_at=changed_at)
    await db.execute(stmt.on_conflict_do_update(index_elements=[UserCacheState.user_id], set_={"status_changed_at": changed_at}))


async def mark_shared_cache_changed(db: AsyncSession) -> None:
    """Record a change to data every user sees, such as an institution

    Every signed-in user's check returns this marker, so the change reaches all of them, which
    the writer's own personal marker could not do

    Args:
        db: Active database session

    Returns:
        None
    """
    changed_at = sa.func.clock_timestamp()
    stmt = insert(SharedCacheState).values(changed_at=changed_at)
    await db.execute(stmt.on_conflict_do_update(index_elements=[SharedCacheState.id], set_={"changed_at": changed_at}))


async def mark_group_member_cache_changed(
    db: AsyncSession,
    user_id: uuid.UUID,
    group_id: uuid.UUID,
) -> None:
    """Record a personal-scope change for a member of a group the caller administers

    Removing a member from a group must invalidate that member's cache, which the
    per-user write policy blocks when an admin removes someone else, so this routes
    through a security-definer helper that bypasses the per-user scoping. The helper
    refuses unless the caller is the member, or administers the given group and the
    member belongs to it, so it has to be called before the membership is deleted

    Args:
        db: Active database session
        user_id: User scope that changed
        group_id: Group the user belongs to and the caller administers

    Returns:
        None

    Raises:
        ProgrammingError: The caller is not the member, or does not administer a group
            the member belongs to
    """
    await db.execute(
        text(f"SELECT {BUMP_GROUP_MEMBER_CACHE}(:user_id, :group_id)"),
        {"user_id": user_id, "group_id": group_id},
    )


async def mark_group_cache_changed(db: AsyncSession, group_id: uuid.UUID) -> None:
    """Record a group-scope app-data change

    Args:
        db: Active database session
        group_id: Group scope that changed

    Returns:
        None
    """
    await _upsert_cache_state(db, GroupCacheState, "group_id", group_id)


async def mark_accounts_changed(db: AsyncSession, account_ids: Iterable[uuid.UUID]) -> None:
    """Record a change to accounts, or to what they hold, for their owners and every group they are shared through

    Call it after a write's other locks, since every writer takes these markers last. A deleted account
    can't be named here, so deleting one marks its owner and groups itself

    Args:
        db: Active database session
        account_ids: The accounts a write changed, each one the caller may write to

    Raises:
        ProgrammingError: The caller may not write to one of the accounts
    """
    await _mark_records_changed(db, MARK_ACCOUNTS_CHANGED, account_ids)


async def mark_base_budgets_changed(db: AsyncSession, base_budget_ids: Iterable[uuid.UUID]) -> None:
    """Record a change to base budgets, or to their periods, for their owners and every group they are shared through

    Args:
        db: Active database session
        base_budget_ids: The base budgets a write changed or is about to delete, each one the caller may change

    Raises:
        ProgrammingError: The caller may not change one of the base budgets
    """
    await _mark_records_changed(db, MARK_BASE_BUDGETS_CHANGED, base_budget_ids)


async def _mark_records_changed(db: AsyncSession, function_name: str, record_ids: Iterable[uuid.UUID]) -> None:
    """Call one of the security-definer functions that mark changed records, which reach other people's markers"""
    unique_ids = list(set(record_ids))
    if not unique_ids:
        return

    # Plain SQL doesn't flush the session, and the function refuses a record it can't find
    await db.flush()
    await db.execute(
        text(f"SELECT {function_name}(:record_ids, :session_id)"),
        {"record_ids": unique_ids, "session_id": current_session_id_ctx.get()},
    )


async def mark_cache_changed_for_scope(
    db: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    group_id: uuid.UUID | None,
) -> None:
    """Record a cache change for a category, merchant, tag or tax-advantaged category, owned by a user or a group

    Args:
        db: Active database session
        user_id: Personal scope owner when the resource is not group-owned
        group_id: Group scope owner when the resource is group-owned

    Returns:
        None
    """
    if group_id is not None:
        await mark_group_cache_changed(db, group_id)
        return
    if user_id is not None:
        await mark_user_cache_changed(db, user_id)


async def _upsert_cache_state(
    db: AsyncSession,
    model: type[UserCacheState] | type[GroupCacheState],
    id_column_name: str,
    id_value: uuid.UUID,
) -> None:
    """Insert or update one cache state row

    Args:
        db: Active database session
        model: Cache state model being updated
        id_column_name: Scope identifier column name
        id_value: Scope identifier value

    Returns:
        None
    """
    changed_at = sa.func.clock_timestamp()
    session_id = current_session_id_ctx.get()
    stmt = insert(model).values(
        {
            id_column_name: id_value,
            "changed_at": changed_at,
            "last_changed_session_id": session_id,
        }
    )

    # Upsert the scope cache timestamp so repeated writes refresh the same row
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=[getattr(model, id_column_name)],
            set_={
                "changed_at": changed_at,
                "last_changed_session_id": session_id,
            },
        ),
    )
