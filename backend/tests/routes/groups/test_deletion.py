"""Deleting a group ends what was shared through it and never takes anyone's account, budget or transactions

No route serves groups until they are built, so each test calls the code that route runs, under the
access rules. Accounts and budgets a group once owned still use its categories, merchants, tags and
tax-advantaged categories, which no request can set up now, so those are written straight to the database
"""

import uuid
from datetime import date

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, update

from app.models.account import Account, AccountPermission
from app.models.budget import BudgetPermission, BudgetTrackedCategory
from app.models.group import Group
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.routes.groups.deletion_helpers import delete_group_for_owner
from tests.conftest import TestSession
from tests.routes.support.group_helpers import (
    seed_group_category,
    seed_group_merchant,
    seed_group_tag,
    seed_group_tax_advantaged_category,
    seed_shared_account,
    seed_shared_base_budget,
    setup_group_with_member,
    user_id_of,
)
from tests.routes.support.identity_helpers import _act_as
from tests.routes.support.transaction_helpers import _create_transaction, _get_system_category_id


async def _delete_group(headers, group_id: str) -> None:
    """Delete a group as the person behind some auth headers"""
    async with _act_as(uuid.UUID(user_id_of(headers))) as session:
        await delete_group_for_owner(session, uuid.UUID(group_id), uuid.UUID(user_id_of(headers)))


async def _count(model) -> int:
    """Return how many rows of a model there are"""
    async with TestSession() as session:
        return await session.scalar(select(func.count()).select_from(model))


async def _personal_changed_at(client, headers) -> str | None:
    """Return when what one person sees last changed, as their cache status reports it"""
    return (await client.get("/me/cache-status", headers=headers)).json()["personal"]["changed_at"]


async def test_deleting_a_group_ends_sharing_and_leaves_every_record_with_its_owner(client):
    """The member's pages refresh and lose the account and the budget, and both stay with the owner along with what the member added"""
    owner, member, _, group_id = await setup_group_with_member(client)
    account_id = await seed_shared_account(client, owner, member)
    base_budget_id = await seed_shared_base_budget(client, owner, member)
    transaction = (await _create_transaction(client, member, account_id, await _get_system_category_id(client, member))).json()

    before = await _personal_changed_at(client, member)

    await _delete_group(owner, group_id)

    assert await _personal_changed_at(client, member) != before
    assert await _count(AccountPermission) == await _count(BudgetPermission) == 0
    for path in (f"/accounts/{account_id}", f"/base-budgets/{base_budget_id}", f"/transactions/{transaction['id']}"):
        assert (await client.get(path, headers=owner)).status_code == 200, path
        assert (await client.get(path, headers=member)).status_code == 404, path


@pytest.mark.parametrize("used", ["category", "budget-category", "merchant", "tag", "tax-advantaged-category"])
async def test_a_group_whose_data_is_still_used_is_not_deleted(client, used):
    """Nothing an account or budget still uses disappears with its group, so the group stays until nothing uses it"""
    owner, member, _, group_id = await setup_group_with_member(client)
    account_id = await seed_shared_account(client, owner, member)
    base_budget_id = await seed_shared_base_budget(client, owner, member)
    transaction = (await _create_transaction(client, owner, account_id, await _get_system_category_id(client, owner))).json()
    seeds = {
        "category": seed_group_category,
        "budget-category": seed_group_category,
        "merchant": seed_group_merchant,
        "tag": seed_group_tag,
        "tax-advantaged-category": seed_group_tax_advantaged_category,
    }
    used_id = uuid.UUID(await seeds[used](client, owner, group_id))
    transaction_id = uuid.UUID(transaction["id"])
    async with TestSession() as session:
        if used == "budget-category":
            session.add(BudgetTrackedCategory(base_budget_id=uuid.UUID(base_budget_id), category_id=used_id, added_at=date(2026, 1, 1)))
        elif used == "tag":
            session.add(TransactionTag(transaction_id=transaction_id, tag_id=used_id))
        elif used == "tax-advantaged-category":
            await session.execute(update(Account).where(Account.id == uuid.UUID(account_id)).values(tax_advantaged_category_id=used_id))
        else:
            await session.execute(update(Transaction).where(Transaction.id == transaction_id).values({f"{used}_id": used_id}))
        await session.commit()

    with pytest.raises(HTTPException) as refused:
        await _delete_group(owner, group_id)

    assert refused.value.status_code == 409
    assert refused.value.detail == "An account or budget still uses this group's categories, merchants, tags or tax-advantaged categories"
    assert await _count(Group) == 1
    assert await _count(AccountPermission) == 1, "sharing carries on"


async def test_only_the_groups_owner_deletes_it(client):
    """A member is refused and the group stays"""
    _, member, _, group_id = await setup_group_with_member(client)

    with pytest.raises(HTTPException) as refused:
        await _delete_group(member, group_id)

    assert (refused.value.status_code, refused.value.detail) == (403, "Only the owner can delete this group")
    assert await _count(Group) == 1
