"""Cascade deletion tests for the Group model

Verifies that deleting a group ends the sharing done through it at the DB level,
and takes nothing its members own
"""

from datetime import date

import pytest
from sqlalchemy import select

from app.models.account import Account, AccountPermission
from app.models.base import AccountKind, AccountType, CategoryKind, PermissionLevel
from app.models.category import Category
from app.models.currency import Currency
from app.models.group import Group, GroupMember
from app.models.transaction import Transaction
from app.models.user import User

# --- Fixtures ---


@pytest.fixture
async def currency(db):
    """Seed a currency for FK references."""
    c = Currency(id="CAD", name="Canadian Dollar", symbol="$", minor_unit_exponent=2)
    db.add(c)
    await db.flush()
    return c


@pytest.fixture
async def user(db, currency):
    """Seed a user."""
    u = User(email="cascade@example.com", first_name="Test", tz="America/Toronto", base_currency="CAD")
    db.add(u)
    await db.flush()
    return u


@pytest.fixture
async def category(db, user):
    """Seed an expense category."""
    c = Category(owner_id=user.id, name="Groceries", kind=CategoryKind.EXPENSE)
    db.add(c)
    await db.flush()
    return c


@pytest.fixture
async def group(db, user):
    """Seed a group owned by the user."""
    g = Group(owner_id=user.id, name="Test Group")
    db.add(g)
    await db.flush()
    return g


@pytest.fixture
async def shared_account(db, user, group):
    """Seed a checking account its owner shares with a second member of the group."""
    member = User(email="member@example.com", first_name="Member", tz="America/Toronto", base_currency="CAD")
    db.add(member)
    await db.flush()
    db.add_all([GroupMember(group_id=group.id, user_id=person.id) for person in (user, member)])
    a = Account(
        owner_id=user.id,
        account_kind=AccountKind.ASSET,
        account_type=AccountType.CHECKING,
        name="Joint Chequing",
        currency="CAD",
    )
    db.add(a)
    await db.flush()
    db.add(AccountPermission(group_id=group.id, user_id=member.id, account_id=a.id, owner_id=user.id, level=PermissionLevel.WRITE))
    await db.flush()
    return a


# --- Tests ---


async def test_delete_group_ends_sharing_and_leaves_the_account_to_its_owner(db, user, group, shared_account, category):
    """Deleting a group takes the access given through it, and keeps the account shared and its transactions."""
    transaction = Transaction(
        created_by_user_id=user.id,
        account_id=shared_account.id,
        category_id=category.id,
        dt=date.today(),
        amount=-1000,
        currency="CAD",
    )
    db.add(transaction)
    await db.flush()
    account_id, transaction_id = shared_account.id, transaction.id

    await db.delete(group)
    await db.flush()
    db.expire_all()

    assert (await db.scalars(select(AccountPermission))).all() == []
    assert await db.get(Account, account_id) is not None
    assert await db.get(Transaction, transaction_id) is not None
