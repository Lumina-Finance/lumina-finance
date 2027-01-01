"""Who an owner can share an account or a budget with, and who can see and take back what they gave

No route serves sharing until it is built, so each test calls the code those routes run, under the
access rules. Every test runs for an account and for a budget, since the two follow the same rules
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import NamedTuple

import pytest
from fastapi import HTTPException
from sqlalchemy import ColumnElement, select

from app.models.account import Account, AccountPermission
from app.models.base import PermissionLevel
from app.models.budget import BaseBudget, BudgetPermission
from app.permissions.accounts import check_account_access, visible_account_condition
from app.permissions.budgets import check_base_budget_access, visible_base_budget_condition
from app.routes.accounts.permissions.grant_helpers import grant_account_permission_to_member
from app.routes.accounts.permissions.listing_helpers import get_account_permissions_for_owner
from app.routes.accounts.permissions.revoke_helpers import revoke_account_permission_for_owner
from app.routes.base_budgets.permissions.grant_helpers import grant_base_budget_permission_to_member
from app.routes.base_budgets.permissions.listing_helpers import get_base_budget_permissions_for_owner
from app.routes.base_budgets.permissions.revoke_helpers import revoke_base_budget_permission_for_owner
from app.schemas.permission import GrantAccountPermissionRequest, GrantBudgetPermissionRequest
from tests.conftest import TestSession
from tests.routes.support import _get_auth_header, sign_up_confirmed
from tests.routes.support.group_helpers import (
    OUTSIDER_SIGNUP,
    create_group,
    remove_member,
    seed_account,
    seed_base_budget,
    seed_group_member,
    setup_group_with_member,
    user_id_of,
)
from tests.routes.support.identity_helpers import _act_as
from tests.routes.support.transaction_helpers import _get_system_category_id


class _Kind(NamedTuple):
    """One kind of record people share, with the code its sharing routes run"""

    path: str
    request: type
    grants: type
    grant: Callable[..., Awaitable]
    list: Callable[..., Awaitable]
    revoke: Callable[..., Awaitable]
    not_own_detail: str
    model: type
    visible: Callable[[uuid.UUID], ColumnElement[bool]]
    check_access: Callable[..., Awaitable]
    not_found_detail: str


_ACCOUNT = _Kind(
    "/accounts",
    GrantAccountPermissionRequest,
    AccountPermission,
    grant_account_permission_to_member,
    get_account_permissions_for_owner,
    revoke_account_permission_for_owner,
    "Only an account's owner can manage who it is shared with",
    Account,
    visible_account_condition,
    check_account_access,
    "Account not found",
)
_BUDGET = _Kind(
    "/base-budgets",
    GrantBudgetPermissionRequest,
    BudgetPermission,
    grant_base_budget_permission_to_member,
    get_base_budget_permissions_for_owner,
    revoke_base_budget_permission_for_owner,
    "Only a budget's owner can manage who it is shared with",
    BaseBudget,
    visible_base_budget_condition,
    check_base_budget_access,
    "Budget not found",
)


class _World(NamedTuple):
    """An owner and a member of their group, and a record of the owner's that nobody else can open yet"""

    kind: _Kind
    owner_headers: dict
    member_headers: dict
    owner_id: str
    member_id: str
    group_id: str
    record_id: str


async def _seed_record(client, kind: _Kind, headers) -> str:
    """Create a record of the given kind for the user behind some auth headers"""
    if kind is _ACCOUNT:
        return await seed_account(client, headers)
    return await seed_base_budget(client, headers, [await _get_system_category_id(client, headers)])


@pytest.fixture(params=[pytest.param(_ACCOUNT, id="account"), pytest.param(_BUDGET, id="budget")])
async def world(request, client) -> _World:
    """Seed the owner, the member and the unshared record"""
    owner_headers, member_headers, member_id, group_id = await setup_group_with_member(client)
    record_id = await _seed_record(client, request.param, owner_headers)
    return _World(request.param, owner_headers, member_headers, user_id_of(owner_headers), member_id, group_id, record_id)


async def _share(world: _World, *, actor: str | None = None, **overrides) -> uuid.UUID:
    """Give the member read access as the owner, unless told otherwise, and return the grant's ID"""
    fields = {"group_id": world.group_id, "user_id": world.member_id, "level": "read", **overrides}
    actor_id = uuid.UUID(actor or world.owner_id)
    async with _act_as(actor_id) as session:
        return (await world.kind.grant(session, uuid.UUID(world.record_id), actor_id, world.kind.request(**fields))).id


async def _shared_with(world: _World, filtered_user_id: str | None = None) -> list[tuple[str, str]]:
    """Return who the owner sees the record shared with, and at which level"""
    owner_id = uuid.UUID(world.owner_id)
    async with _act_as(owner_id) as session:
        grants = await world.kind.list(session, uuid.UUID(world.record_id), owner_id, uuid.UUID(filtered_user_id) if filtered_user_id else None)
        return [(str(grant.user_id), grant.level.value) for grant in grants]


async def _revoke(world: _World, grant_id: uuid.UUID, *, actor: str | None = None, record_id: str | None = None) -> None:
    """Take back a grant as the owner, unless told otherwise"""
    actor_id = uuid.UUID(actor or world.owner_id)
    async with _act_as(actor_id) as session:
        await world.kind.revoke(session, uuid.UUID(record_id or world.record_id), grant_id, actor_id)


async def _member_opens(client, world: _World) -> int:
    """Return the status the member gets when they open the record"""
    return (await client.get(f"{world.kind.path}/{world.record_id}", headers=world.member_headers)).status_code


async def _group_changed_at(client, world: _World) -> str | None:
    """Return when the group's data last changed, as the member's cache status reports it"""
    status = (await client.get("/me/cache-status", headers=world.member_headers)).json()
    return status["groups"].get(world.group_id, {}).get("changed_at")


async def test_owner_shares_changes_the_level_and_takes_it_back(client, world):
    """The member can open the record only while the owner shares it, and sharing again changes the level in place"""
    assert await _member_opens(client, world) == 404

    grant_id = await _share(world)
    assert await _member_opens(client, world) == 200
    assert await _share(world, level="write") == grant_id
    assert await _shared_with(world) == [(world.member_id, "write")]
    assert await _shared_with(world, world.owner_id) == []

    await _revoke(world, grant_id)
    assert await _member_opens(client, world) == 404
    assert await _shared_with(world) == []
    with pytest.raises(HTTPException) as gone:
        await _revoke(world, grant_id)
    assert (gone.value.status_code, gone.value.detail) == (404, "Permission not found")


async def test_sharing_and_taking_it_back_each_refresh_what_the_member_sees(client, world):
    """The member's app reloads when the owner shares the record and again when they take it back"""
    before = await _group_changed_at(client, world)
    grant_id = await _share(world)
    shared = await _group_changed_at(client, world)
    await _revoke(world, grant_id)

    assert len({before, shared, await _group_changed_at(client, world)}) == 3


async def test_deleting_a_shared_record_refreshes_what_the_member_sees(client, world):
    """The record leaves the member's app too, though the delete takes their access with it"""
    await _share(world)
    before = await _group_changed_at(client, world)

    deleted = await client.delete(f"{world.kind.path}/{world.record_id}", headers=world.owner_headers)

    assert deleted.status_code == 204, deleted.text
    assert await _group_changed_at(client, world) != before


async def test_owner_cannot_share_with_themself_or_outside_a_group_they_both_belong_to(client, world):
    """Each refusal says what is wrong, and a group the owner isn't in reads as one that doesn't exist"""
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))
    others_group_id = await create_group(client, outsider_headers)
    await seed_group_member(others_group_id, world.member_id)
    refusals = [
        ({"user_id": world.owner_id}, 422, "An owner already has full access"),
        ({"user_id": user_id_of(outsider_headers)}, 422, "User is not a member of this group"),
        ({"group_id": others_group_id}, 404, "Group not found"),
    ]

    for fields, status_code, detail in refusals:
        with pytest.raises(HTTPException) as refused:
            await _share(world, **fields)
        assert (refused.value.status_code, refused.value.detail) == (status_code, detail)
    assert await _shared_with(world) == []


@pytest.mark.parametrize("level", ["read", "write", "admin"])
async def test_only_the_owner_manages_sharing(client, world, level):
    """Someone the record is shared with can't share it on, list who has it or take it back, whatever their level"""
    grant_id = await _share(world, level=level)
    member_id = uuid.UUID(world.member_id)

    with pytest.raises(HTTPException) as sharing:
        await _share(world, actor=world.member_id, user_id=world.owner_id)
    with pytest.raises(HTTPException) as revoking:
        await _revoke(world, grant_id, actor=world.member_id)
    async with _act_as(member_id) as session:
        with pytest.raises(HTTPException) as listing:
            await world.kind.list(session, uuid.UUID(world.record_id), member_id)

    refusals = {(refused.value.status_code, refused.value.detail) for refused in (sharing, revoking, listing)}
    assert refusals == {(403, world.kind.not_own_detail)}
    assert await _shared_with(world) == [(world.member_id, level)]


async def test_the_apps_own_checks_keep_out_someone_else_while_the_database_rules_are_off(client, world):
    """The access the owner gave the member opens nothing for a third person, in a session the database rules don't cover"""
    outsider_id = uuid.UUID(user_id_of(_get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))))
    await _share(world, level="admin")
    record_id, kind = uuid.UUID(world.record_id), world.kind

    async with TestSession() as session:
        opened = await kind.check_access(session, record_id, uuid.UUID(world.member_id), PermissionLevel.ADMIN)
        with pytest.raises(HTTPException) as refused:
            await kind.check_access(session, record_id, outsider_id, PermissionLevel.READ)
        listed = [
            list(await session.scalars(select(kind.model.id).where(kind.visible(person_id))))
            for person_id in (uuid.UUID(world.member_id), outsider_id)
        ]

    assert opened.id == record_id
    assert (refused.value.status_code, refused.value.detail) == (404, kind.not_found_detail)
    assert listed == [[record_id], []]


async def test_someone_it_is_not_shared_with_is_told_it_does_not_exist(client, world):
    """A member of the owner's group learns nothing about a record the owner hasn't shared with them"""
    with pytest.raises(HTTPException) as refused:
        await _share(world, actor=world.member_id, user_id=world.owner_id)

    assert (refused.value.status_code, refused.value.detail) == (404, world.kind.not_found_detail)


async def test_a_grant_is_taken_back_only_through_its_own_record(client, world):
    """Naming another record of the owner's finds no such grant, and the access stays"""
    grant_id = await _share(world)
    other_id = await _seed_record(client, world.kind, world.owner_headers)

    with pytest.raises(HTTPException) as refused:
        await _revoke(world, grant_id, record_id=other_id)

    assert (refused.value.status_code, refused.value.detail) == (404, "Permission not found")
    assert await _member_opens(client, world) == 200


@pytest.mark.parametrize("leaver", ["owner", "member"])
async def test_sharing_ends_when_either_person_leaves_the_group(client, world, leaver):
    """Access through a group lasts only while both people belong to it, and the owner keeps the record"""
    await _share(world)

    await remove_member(world.group_id, world.owner_id if leaver == "owner" else world.member_id)

    assert await _member_opens(client, world) == 404
    assert (await client.get(f"{world.kind.path}/{world.record_id}", headers=world.owner_headers)).status_code == 200
    async with TestSession() as session:
        assert list(await session.scalars(select(world.kind.grants.id))) == []


async def test_access_through_a_second_group_outlives_the_first(client, world):
    """Two people sharing through two groups keep the access given through one when the other ends"""
    second_group_id = await create_group(client, world.owner_headers, name="Hiking Friends")
    await seed_group_member(second_group_id, world.member_id)
    first = await _share(world, level="write")
    second = await _share(world, group_id=second_group_id)

    assert first != second
    listed = (await client.get(world.kind.path, headers=world.member_headers)).json()
    assert [row["id"] for row in listed] == [world.record_id]

    await remove_member(world.group_id, world.member_id)
    assert await _member_opens(client, world) == 200
    await remove_member(second_group_id, world.member_id)
    assert await _member_opens(client, world) == 404
