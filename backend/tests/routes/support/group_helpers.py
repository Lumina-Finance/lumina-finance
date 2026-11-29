"""Seeding groups and the records they own, since no route serves groups

The server answers 404 for every group route and refuses a create request that names a group, so a
test of what a group's members can read or change seeds its data here instead. Each seed runs the
app's own creation code with the validation the request schemas now add left out, so a seeded
record is what the creation route made while groups were served. A seed acts as the user behind
the auth headers it is given
"""

import base64
import importlib
import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager

from pydantic import BaseModel
from sqlalchemy import delete, update

from app.database import current_session_id_ctx
from app.models.group import GroupMember
from app.models.user import User
from app.routes.accounts.creation_helpers import create_account_for_user
from app.routes.base_budgets.creation_helpers import create_base_budget_and_get_response
from app.routes.categories.creation_helpers import create_category_for_user
from app.routes.groups.creation_helpers import create_group_and_get_response
from app.routes.merchants.creation_helpers import create_merchant_for_user
from app.routes.tags.creation_helpers import create_tag_for_user
from app.routes.tax_advantaged_categories.tac_category_creation_helpers import create_tax_advantaged_category_with_metrics
from app.schemas.account import CreateAccountRequest
from app.schemas.budget import CreateBaseBudgetRequest
from app.schemas.category import CreateCategoryRequest
from app.schemas.group import CreateGroupRequest
from app.schemas.merchant import CreateMerchantRequest
from app.schemas.tag import CreateTagRequest
from app.schemas.tax_advantaged_category import CreateTaxAdvantagedCategoryRequest
from app.services.cache_state import mark_group_cache_changed
from app.utils.dates import resolve_timezone
from tests.conftest import TestSession
from tests.routes.support.auth_helpers import _create_user, _get_auth_header, sign_up_confirmed

# The module whose clock a test freezes to set the date a base budget is created on
BASE_BUDGET_ROUTES = importlib.import_module("app.routes.base_budgets.router")

ACCOUNT_DEFAULTS = {
    "account_kind": "asset",
    "account_type": "checking",
    "name": "Joint Chequing",
    "currency": "CAD",
    "credit_limit": None,
    "starting_balance": None,
    "notes": None,
    "is_archived": False,
    "tax_advantaged_category_id": None,
    "institution_id": None,
}
BASE_BUDGET_DEFAULTS = {
    "name": "Family Budget",
    "currency": "CAD",
    "recurrence_freq": "monthly",
    "recurrence_dom": 1,
    "instance_length": 1,
    "recurrence_weekday": None,
    "recurrence_month": None,
    "recurs": False,
    "period_start": None,
    "overall_limit": None,
}
TAX_ADVANTAGED_CATEGORY_DEFAULTS = {
    "name": "Shared TFSA",
    "tax_treatment": "tax_free",
    "currency": "CAD",
    "lifetime_contribution_limit": None,
    "accrued_contributions": 0,
    "counts_internal_transfers": False,
}

# Sign-up fields of a user who belongs to no group a test seeds
OUTSIDER_SIGNUP = {
    "email": "outsider@example.com",
    "password": "SecurePassword123!",
    "first_name": "Outsider",
    "tz": "America/Toronto",
    "base_currency": "CAD",
}


@contextmanager
def _seeding_without_a_session() -> Iterator[None]:
    """Clear the session ID while a seed writes, and put it back afterwards

    The request a test sent last leaves its session in the process, so a cache marker a seed
    writes would otherwise read as a change that session made
    """
    token = current_session_id_ctx.set(None)
    try:
        yield
    finally:
        current_session_id_ctx.reset(token)


def _build_request(model: type[BaseModel], defaults: dict, overrides: dict, **fixed):
    """Build a create request without validating it, and refuse an override the request has no field for

    Args:
        model: The create request's schema
        defaults: Field values a seed gives unless told otherwise
        overrides: Field values the caller asked for
        **fixed: Field values the seed sets and the caller cannot change

    Raises:
        TypeError: An override names no field of the request, and Pydantic would drop it silently
    """
    unknown = sorted(set(overrides) - set(model.model_fields))
    if unknown:
        raise TypeError(f"{model.__name__} has no field named {', '.join(unknown)}")
    return model.model_construct(**{**defaults, **overrides}, **fixed)


def user_id_of(headers) -> str:
    """Return the ID of the signed-in user behind some auth headers

    The ID is read from the access token's subject and not asked of the server, since a request
    to /me would reach an installed allowance check that a test is counting
    """
    token = headers["Authorization"].removeprefix("Bearer ")
    payload = token.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    return claims["sub"]


async def _acting_user(session, headers) -> User:
    """Return the user behind some auth headers, loaded in a seeding session"""
    return await session.get(User, uuid.UUID(user_id_of(headers)))


async def create_group(client, headers, name: str = "Smith Family") -> str:
    """Seed a group owned and administered by the user behind some auth headers

    Args:
        client: The async test client
        headers: Auth headers of the group's owner
        name: The group's name

    Returns:
        The new group's ID
    """
    with _seeding_without_a_session():
        async with TestSession() as session:
            group = await create_group_and_get_response(session, await _acting_user(session, headers), CreateGroupRequest(name=name))
            return str(group.id)


async def seed_group_member(group_id: str, user_id: str, *, is_admin: bool = False) -> None:
    """Add a user to a group, as a non-admin unless told otherwise"""
    with _seeding_without_a_session():
        async with TestSession() as session:
            session.add(GroupMember(group_id=uuid.UUID(group_id), user_id=uuid.UUID(user_id), is_admin=is_admin))
            await mark_group_cache_changed(session, uuid.UUID(group_id))
            await session.commit()


async def promote_member(group_id: str, user_id: str) -> None:
    """Make a member of a group one of its admins, directly in the database

    Args:
        group_id: UUID of the group
        user_id: UUID of the member
    """
    async with TestSession() as session:
        await session.execute(
            update(GroupMember)
            .where(GroupMember.group_id == uuid.UUID(group_id), GroupMember.user_id == uuid.UUID(user_id))
            .values(is_admin=True)
        )
        await session.commit()


async def remove_member(group_id: str, user_id: str) -> None:
    """Remove a member from a group, directly in the database

    Args:
        group_id: UUID of the group
        user_id: UUID of the member
    """
    async with TestSession() as session:
        await session.execute(delete(GroupMember).where(GroupMember.group_id == uuid.UUID(group_id), GroupMember.user_id == uuid.UUID(user_id)))
        await session.commit()


async def setup_group_with_member(client) -> tuple[dict, dict, str, str]:
    """Seed a group with its owner as admin and a second user as a regular member

    Args:
        client: The async test client

    Returns:
        Tuple of (admin_headers, member_headers, member_user_id, group_id)
    """
    admin_headers = _get_auth_header(await _create_user(client))
    group_id = await create_group(client, admin_headers)
    member_response = await sign_up_confirmed(
        client,
        {
            "email": "member@example.com",
            "password": "SecurePassword123!",
            "first_name": "Member",
            "tz": "America/Toronto",
            "base_currency": "CAD",
        },
    )
    member_user_id = member_response.json()["user"]["id"]
    await seed_group_member(group_id, member_user_id)
    return admin_headers, _get_auth_header(member_response), member_user_id, group_id


async def seed_group_account(client, headers, group_id: str, **overrides) -> str:
    """Create a group account as one of the group's admins, and return its ID

    Args:
        client: The async test client
        headers: Auth headers of a user who administers the group
        group_id: The group that owns the account
        **overrides: Fields to override in the default account
    """
    request = _build_request(CreateAccountRequest, ACCOUNT_DEFAULTS, overrides, group_id=uuid.UUID(group_id))
    with _seeding_without_a_session():
        async with TestSession() as session:
            account = await create_account_for_user(session, await _acting_user(session, headers), request)
            return str(account.id)


async def seed_group_category(client, headers, group_id: str, **overrides) -> str:
    """Create a group category as a member of the group, and return its ID

    Args:
        client: The async test client
        headers: Auth headers of a user who belongs to the group
        group_id: The group that owns the category
        **overrides: Fields to override in the default category
    """
    request = _build_request(
        CreateCategoryRequest,
        {"name": "Shared Groceries", "kind": "expense", "icon": None},
        overrides,
        group_id=uuid.UUID(group_id),
    )
    with _seeding_without_a_session():
        async with TestSession() as session:
            category = await create_category_for_user(session, uuid.UUID(user_id_of(headers)), request)
            return str(category.id)


async def seed_group_tag(client, headers, group_id: str, name: str = "Shared Tag") -> str:
    """Create a group tag as a member of the group, and return its ID

    Args:
        client: The async test client
        headers: Auth headers of a user who belongs to the group
        group_id: The group that owns the tag
        name: The tag's name
    """
    request = CreateTagRequest.model_construct(name=name, group_id=uuid.UUID(group_id))
    with _seeding_without_a_session():
        async with TestSession() as session:
            tag = await create_tag_for_user(session, uuid.UUID(user_id_of(headers)), request)
            return str(tag.id)


async def seed_group_merchant(client, headers, group_id: str, name: str = "Shared Merchant", default_category_id: str | None = None) -> str:
    """Create a group merchant as a member of the group, and return its ID

    Args:
        client: The async test client
        headers: Auth headers of a user who belongs to the group
        group_id: The group that owns the merchant
        name: The merchant's name
        default_category_id: The category new transactions with the merchant take, if any
    """
    request = CreateMerchantRequest.model_construct(
        name=name,
        default_category_id=uuid.UUID(default_category_id) if default_category_id else None,
        group_id=uuid.UUID(group_id),
    )
    with _seeding_without_a_session():
        async with TestSession() as session:
            merchant = await create_merchant_for_user(session, uuid.UUID(user_id_of(headers)), request)
            return str(merchant.id)


async def seed_group_base_budget(client, headers, group_id: str, category_ids: list[str], **overrides) -> str:
    """Create a group budget as one of the group's admins, and return its ID

    The budget is created on the date in the user's time zone that the base budget route reads
    from its clock, so a test that freezes that clock sees the frozen date.

    Args:
        client: The async test client
        headers: Auth headers of a user who administers the group
        group_id: The group that owns the budget
        category_ids: IDs of the categories the budget tracks
        **overrides: Fields to override in the default budget, as real types such as a date for period_start
    """
    request = _build_request(
        CreateBaseBudgetRequest,
        BASE_BUDGET_DEFAULTS,
        overrides,
        category_ids=[uuid.UUID(category_id) for category_id in category_ids],
        group_id=uuid.UUID(group_id),
    )
    with _seeding_without_a_session():
        async with TestSession() as session:
            user = await _acting_user(session, headers)
            today = BASE_BUDGET_ROUTES.datetime.now(resolve_timezone(user.tz)).date()
            base_budget = await create_base_budget_and_get_response(session, user, request, today)
            return str(base_budget.id)


async def create_group_base_budget(client, headers, group_id: str, *, name: str = "Family Budget", category_name: str = "Shared") -> str:
    """Seed a group category and a group base budget tracking it, and return the budget's ID

    Args:
        client: The async test client
        headers: Auth headers of a user who administers the group
        group_id: The group that owns the budget
        name: The budget's name, changed to seed several budgets in one group
        category_name: The category's name, changed to seed several budgets in one group
    """
    category_id = await seed_group_category(client, headers, group_id, name=category_name)
    return await seed_group_base_budget(client, headers, group_id, [category_id], name=name)


async def seed_group_tax_advantaged_category(client, headers, group_id: str, **overrides) -> str:
    """Create a group tax-advantaged category as a member of the group, and return its ID

    Args:
        client: The async test client
        headers: Auth headers of a user who belongs to the group
        group_id: The group that owns the category
        **overrides: Fields to override in the default category
    """
    request = _build_request(CreateTaxAdvantagedCategoryRequest, TAX_ADVANTAGED_CATEGORY_DEFAULTS, overrides, group_id=uuid.UUID(group_id))
    with _seeding_without_a_session():
        async with TestSession() as session:
            category = await create_tax_advantaged_category_with_metrics(session, await _acting_user(session, headers), request)
            return str(category.id)
