"""Which cached figures an import marks stale when it touches more than one account

An import writes rows into every account its file names, and marks each of them changed for its owner
and for everyone it is shared with. Most import tests use one account of the user's own, so they never
reach an account someone else owns.

The marks of the other account's owner and of the group it is shared through are what this can check.
The user's own figures are marked whatever the accounts are, so finding that mark says nothing about them.

The marking is called directly rather than through a committed import, because nothing the route
returns says whose figures were marked, and the tables holding them are not exposed by any endpoint.
"""

from datetime import date

from sqlalchemy import select

from app.models.account import AccountPermission
from app.models.base import PermissionLevel
from app.models.cache_state import GroupCacheState, UserCacheState
from app.models.group import Group, GroupMember
from app.services.importers.shared.save_results import mark_import_caches_changed
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _build_account
from tests.routes.support.identity_helpers import _act_as, _seed_users


async def test_an_import_reaching_a_shared_account_after_an_own_one_marks_its_owner_and_group():
    """The marking carries on past the user's own account, so the shared account behind it still refreshes for the others."""
    user, partner = await _seed_users("import@example.com", "partner@example.com")
    async with TestSession() as session:
        group = Group(owner_id=partner.id, name="Household")
        own, shared = _build_account(user.id, "Chequing"), _build_account(partner.id, "Joint Savings")
        session.add_all([group, own, shared])
        await session.flush()
        session.add_all([GroupMember(group_id=group.id, user_id=person.id) for person in (user, partner)])
        await session.flush()
        session.add(
            AccountPermission(group_id=group.id, user_id=user.id, account_id=shared.id, owner_id=partner.id, level=PermissionLevel.WRITE)
        )
        await session.commit()

    async with _act_as(user.id) as session:
        await mark_import_caches_changed(session, user.id, {own.id: date(2026, 4, 10), shared.id: date(2026, 4, 12)})
        await session.commit()

    async with TestSession() as session:
        assert set(await session.scalars(select(UserCacheState.user_id))) == {user.id, partner.id}
        assert set(await session.scalars(select(GroupCacheState.group_id))) == {group.id}
