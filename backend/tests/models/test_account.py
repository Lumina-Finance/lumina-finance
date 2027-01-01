import pytest
from sqlalchemy.exc import IntegrityError

from app.models.account import Account
from app.models.base import AccountKind, AccountType
from app.models.currency import Currency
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
    """Seed a user for FK references."""
    u = User(email="john@example.com", first_name="John", last_name="Doe", tz="America/Toronto", base_currency="CAD")
    db.add(u)
    await db.flush()
    return u


# --- Defaults ---


async def test_created_at_auto_set(db, user, currency):
    """created_at should be set automatically by the database."""
    a = Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Checking", currency="CAD")
    db.add(a)
    await db.flush()
    await db.refresh(a)

    assert a.created_at is not None


async def test_is_archived_defaults_to_false(db, user, currency):
    """is_archived should default to false."""
    a = Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Checking", currency="CAD")
    db.add(a)
    await db.flush()

    result = await db.get(Account, a.id)
    assert result.is_archived is False


async def test_nullable_fields_default_to_null(db, user, currency):
    """institution_id should default to null."""
    a = Account(owner_id=user.id, account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Checking", currency="CAD")
    db.add(a)
    await db.flush()

    result = await db.get(Account, a.id)
    assert result.institution_id is None


# --- Constraints ---


async def test_account_without_an_owner_rejected(db, currency):
    """Every account belongs to a person."""
    db.add(Account(account_kind=AccountKind.ASSET, account_type=AccountType.CHECKING, name="Orphan", currency="CAD"))
    with pytest.raises(IntegrityError, match="owner_id"):
        await db.flush()
