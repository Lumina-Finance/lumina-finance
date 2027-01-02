"""What each person sharing an account, a budget or a group may change, at the database level

Runs as the runtime app role, with no route in front, so each refusal here holds even where a
route forgets to check. A change to a row the person can't change either raises or changes nothing,
and both count as refused
"""

import uuid
from collections.abc import Callable, Iterable
from datetime import UTC, date, datetime, timedelta
from typing import NamedTuple
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import Executable, delete, insert, select, text, update
from sqlalchemy.exc import ProgrammingError

from app.db.rls.functions import (
    BANK_IMPORTED_TRANSACTION_IDS,
    LIVE_BANK_LINKS,
    LOCK_BANK_IMPORTS,
    MARK_ACCOUNTS_CHANGED,
    MARK_BASE_BUDGETS_CHANGED,
    RELEASE_BANK_IMPORTS,
)
from app.models.account import Account, AccountBalanceSnapshot, AccountPermission, TaxAdvantagedCategory
from app.models.account_import_layout import AccountImportLayout
from app.models.account_import_source import AccountImportSource
from app.models.bank_hold import BankHold
from app.models.bank_transaction import BankTransaction
from app.models.base import AccountKind, AccountType, PermissionLevel, RecurrenceFreq, TaxTreatment
from app.models.budget import BaseBudget, Budget, BudgetPermission, BudgetTrackedCategory
from app.models.cache_state import GroupCacheState, UserCacheState
from app.models.category import Category
from app.models.group import Group, GroupMember
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction
from app.models.transaction_link import TransactionLink
from app.models.user import User
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import (
    _build_bank_link,
    _build_bank_transaction,
    _build_pending_transaction,
    _build_unlinked_link,
    _commit_listed_connection,
    _is_dismissed,
    _still_stored,
)
from tests.routes.support.identity_helpers import _act_as, _seed_users

_SESSION_ID = uuid.uuid4()
_PERIOD = {"period_start": date(2026, 3, 1), "period_end": date(2026, 3, 31), "overall_limit": 10000}
_LAYOUT = {
    "header_key": "k" * 64,
    "headers": ["Date", "Amount"],
    "delimiter": ",",
    "header_row": 0,
    "column_map": {"date": "Date", "amount": "Amount"},
    "date_format": "YYYY-MM-DD",
    "amount_format": {},
}

# Everyone in the shared world. The owner made the group, administers it and owns the account and
# budget shared through it, the co-admin only administers it, and the next two hold that level on the
# account and budget. The guest belongs to the group with no grant, and the stranger doesn't belong to it
_ROLES = ("owner", "co_admin", "writer", "reader", "guest", "stranger")
_ADMINS = {"owner", "co_admin"}
_WRITERS = {"owner", "writer"}
_LEVELS = {"writer": PermissionLevel.WRITE, "reader": PermissionLevel.READ}


class _Shared(NamedTuple):
    """An account and budget shared through a group, with their records, and each person's own account and budget"""

    users: dict[str, uuid.UUID]
    group: Group
    # The same people in the same roles with nothing shared, so deleting it meets no other rule
    empty_group: Group
    # A second group with other roles. The guest owns it without being its admin, the writer is its
    # admin, and the owner is a plain member
    guests_group: Group
    account: Account
    # A second account with the same owner and grants and nothing on it, so deleting it meets no other rule
    empty_account: Account
    base_budget: BaseBudget
    period: Budget
    category_id: uuid.UUID
    other_category_id: uuid.UUID
    expense: Transaction
    refund: Transaction
    # A second pair on the shared account, linked and tagged
    linked_expense: Transaction
    linked_refund: Transaction
    tag: Tag
    # The stranger's own tag. Nobody else sees it
    private_tag: Tag
    own_accounts: dict[str, Account]
    own_transactions: dict[str, Transaction]
    own_base_budgets: dict[str, BaseBudget]


def _base_budget_values(name: str, owner_id: uuid.UUID) -> dict:
    """Return the columns of a person's monthly budget"""
    return {"id": uuid.uuid4(), "owner_id": owner_id, "name": name, "currency": "CAD", "recurrence_freq": RecurrenceFreq.MONTHLY}


def _account_values(name: str, owner_id: uuid.UUID) -> dict:
    """Return the columns of a person's chequing account"""
    kind = {"account_kind": AccountKind.ASSET, "account_type": AccountType.CHECKING}
    return {"id": uuid.uuid4(), "owner_id": owner_id, "name": name, "currency": "CAD", **kind}


def _transaction_values(creator_id: uuid.UUID, account_id: uuid.UUID, category_id: uuid.UUID, amount: int = -1250) -> dict:
    """Return the columns of a transaction a person adds to an account"""
    return {
        "id": uuid.uuid4(),
        "created_by_user_id": creator_id,
        "account_id": account_id,
        "category_id": category_id,
        "dt": date(2026, 3, 5),
        "amount": amount,
        "currency": "CAD",
    }


@pytest.fixture
async def shared() -> _Shared:
    """Seed the shared world"""
    people = await _seed_users(*(f"{role}@example.com" for role in _ROLES))
    users = {role: person.id for role, person in zip(_ROLES, people, strict=True)}
    group = Group(id=uuid.uuid4(), owner_id=users["owner"], name="Household")
    empty_group = Group(id=uuid.uuid4(), owner_id=users["owner"], name="Friends")
    guests_group = Group(id=uuid.uuid4(), owner_id=users["guest"], name="Others")
    tfsa = TaxAdvantagedCategory(
        id=uuid.uuid4(), category_owner_user_id=users["owner"], name="TFSA", tax_treatment=TaxTreatment.TAX_FREE, currency="CAD"
    )
    account, empty_account = (
        Account(**_account_values(name, users["owner"]), tax_advantaged_category_id=tfsa.id) for name in ("Joint", "Joint Savings")
    )
    base_budget = BaseBudget(**_base_budget_values("Food", users["owner"]))
    period = Budget(id=uuid.uuid4(), base_budget_id=base_budget.id, **_PERIOD)
    own_accounts = {role: Account(**_account_values("Own", user_id)) for role, user_id in users.items()}
    own_base_budgets = {role: BaseBudget(**_base_budget_values("Own", user_id)) for role, user_id in users.items()}
    tag, own_rows_tag = (Tag(id=uuid.uuid4(), owner_id=users["owner"], group_id=group.id, name=name) for name in ("Trip", "Work"))
    private_tag = Tag(id=uuid.uuid4(), owner_id=users["stranger"], name="Private")
    async with TestSession() as session:
        category_id, other_category_id = (await session.scalars(select(Category.id).where(Category.is_system).limit(2))).all()
        expense, linked_expense = (Transaction(**_transaction_values(users["owner"], account.id, category_id)) for _ in range(2))
        refund, linked_refund = (Transaction(**_transaction_values(users["owner"], account.id, category_id, 500)) for _ in range(2))
        own_transactions = {
            role: Transaction(**_transaction_values(users[role], own.id, category_id, 500)) for role, own in own_accounts.items()
        }
        session.add_all([group, empty_group, guests_group, tfsa])
        await session.flush()
        session.add_all(
            GroupMember(group_id=joined.id, user_id=users[role], is_admin=role in _ADMINS)
            for joined in (group, empty_group)
            for role in _ROLES
            if role != "stranger"
        )
        session.add_all(
            GroupMember(group_id=guests_group.id, user_id=users[role], is_admin=role == "writer") for role in ("guest", "writer", "owner")
        )
        session.add_all(
            [account, empty_account, base_budget, tag, own_rows_tag, private_tag, *own_accounts.values(), *own_base_budgets.values()]
        )
        await session.flush()
        for role, level in _LEVELS.items():
            grant = {"group_id": group.id, "user_id": users[role], "owner_id": users["owner"], "level": level}
            session.add_all(AccountPermission(account_id=granted.id, **grant) for granted in (account, empty_account))
            session.add(BudgetPermission(base_budget_id=base_budget.id, **grant))
        session.add_all([expense, refund, linked_expense, linked_refund, *own_transactions.values()])
        await session.flush()
        session.add_all(
            [
                TransactionTag(transaction_id=linked_expense.id, tag_id=tag.id),
                *(TransactionTag(transaction_id=own.id, tag_id=own_rows_tag.id) for own in own_transactions.values()),
                *(AccountBalanceSnapshot(account_id=own.id, dt=date(2026, 3, 7), balance=100) for own in own_accounts.values()),
                TransactionLink(refund_transaction_id=linked_refund.id, original_transaction_id=linked_expense.id),
                AccountBalanceSnapshot(account_id=account.id, dt=date(2026, 3, 5), balance=100),
                AccountImportLayout(account_id=account.id, **_LAYOUT),
                AccountImportSource(account_id=account.id, source="generic"),
                period,
                BudgetTrackedCategory(base_budget_id=base_budget.id, category_id=category_id, added_at=date(2026, 1, 1)),
            ]
        )
        await session.commit()
    return _Shared(
        users,
        group,
        empty_group,
        guests_group,
        account,
        empty_account,
        base_budget,
        period,
        category_id,
        other_category_id,
        expense,
        refund,
        linked_expense,
        linked_refund,
        tag,
        private_tag,
        own_accounts,
        own_transactions,
        own_base_budgets,
    )


async def _changes(user_id: uuid.UUID, statement: Executable) -> bool:
    """Whether a person's statement changes a row, discarding the change"""
    async with _act_as(user_id) as session:
        try:
            return (await session.execute(statement)).rowcount > 0
        except ProgrammingError as error:
            assert "row-level security" in str(error), error
            return False


async def _roles_changing(shared: _Shared, build: Callable[[_Shared, str], Executable]) -> set[str]:
    """Return the people whose statement, built for them, changes a row"""
    return {role for role in _ROLES if await _changes(shared.users[role], build(shared, role))}


def _membership(shared: _Shared, role: str) -> tuple:
    """Return the condition picking one person's membership of the shared group"""
    return GroupMember.group_id == shared.group.id, GroupMember.user_id == shared.users[role]


def _grant(shared: _Shared, model: type, role: str, level: PermissionLevel) -> dict:
    """Return the columns of a grant to one person on the shared account or budget"""
    resource = {"account_id": shared.account.id} if model is AccountPermission else {"base_budget_id": shared.base_budget.id}
    return {"group_id": shared.group.id, "user_id": shared.users[role], "owner_id": shared.users["owner"], "level": level, **resource}


def _cases(*cases: tuple[str, Iterable[str], Callable[[_Shared, str], Executable]]) -> list:
    """Return each change with who may make it, named for the test report"""
    return [pytest.param(set(allowed), build, id=name) for name, allowed, build in cases]


_ACCOUNT_CHANGES = _cases(
    ("rename", _WRITERS, lambda s, _: update(Account).where(Account.id == s.account.id).values(name="Mine")),
    # The owner's tax-advantaged category counts every account linked to it, and isn't shared with the account
    (
        "unlink_tax_advantaged_category",
        {"owner"},
        lambda s, _: update(Account).where(Account.id == s.account.id).values(tax_advantaged_category_id=None),
    ),
    ("delete", {"owner"}, lambda s, _: delete(Account).where(Account.id == s.empty_account.id)),
    ("add_in_the_owners_name", {"owner"}, lambda s, _: insert(Account).values(**_account_values("New", s.users["owner"]))),
    (
        "add_transaction",
        _WRITERS,
        lambda s, role: insert(Transaction).values(**_transaction_values(s.users[role], s.account.id, s.category_id)),
    ),
    ("edit_transaction", _WRITERS, lambda s, _: update(Transaction).where(Transaction.id == s.expense.id).values(amount=-1)),
    ("delete_transaction", _WRITERS, lambda s, _: delete(Transaction).where(Transaction.id == s.expense.id)),
    (
        "move_transaction_out",
        _WRITERS,
        lambda s, role: update(Transaction).where(Transaction.id == s.expense.id).values(account_id=s.own_accounts[role].id),
    ),
    (
        "move_transaction_in",
        _WRITERS,
        lambda s, role: update(Transaction).where(Transaction.id == s.own_transactions[role].id).values(account_id=s.account.id),
    ),
    (
        "add_snapshot",
        _WRITERS,
        lambda s, _: insert(AccountBalanceSnapshot).values(account_id=s.account.id, dt=date(2026, 3, 6), balance=1),
    ),
    (
        "edit_snapshot",
        _WRITERS,
        lambda s, _: update(AccountBalanceSnapshot).where(AccountBalanceSnapshot.account_id == s.account.id).values(balance=1),
    ),
    (
        "move_snapshot_in",
        _WRITERS,
        lambda s, role: (
            update(AccountBalanceSnapshot).where(AccountBalanceSnapshot.account_id == s.own_accounts[role].id).values(account_id=s.account.id)
        ),
    ),
    (
        "move_snapshot_out",
        _WRITERS,
        lambda s, role: (
            update(AccountBalanceSnapshot).where(AccountBalanceSnapshot.account_id == s.account.id).values(account_id=s.own_accounts[role].id)
        ),
    ),
    ("delete_snapshot", _WRITERS, lambda s, _: delete(AccountBalanceSnapshot).where(AccountBalanceSnapshot.account_id == s.account.id)),
    (
        "add_import_layout",
        _WRITERS,
        lambda s, _: insert(AccountImportLayout).values(account_id=s.account.id, **{**_LAYOUT, "header_key": "n" * 64}),
    ),
    ("edit_import_layout", _WRITERS, lambda s, _: update(AccountImportLayout).values(header_row=1)),
    ("delete_import_layout", _WRITERS, lambda s, _: delete(AccountImportLayout)),
    ("add_import_source", _WRITERS, lambda s, _: insert(AccountImportSource).values(account_id=s.empty_account.id, source="generic")),
    ("edit_import_source", _WRITERS, lambda s, _: update(AccountImportSource).values(source="ofx")),
    ("delete_import_source", _WRITERS, lambda s, _: delete(AccountImportSource)),
    ("tag_transaction", _WRITERS, lambda s, _: insert(TransactionTag).values(transaction_id=s.expense.id, tag_id=s.tag.id)),
    (
        "move_tag",
        _WRITERS,
        lambda s, _: update(TransactionTag).where(TransactionTag.transaction_id == s.linked_expense.id).values(transaction_id=s.expense.id),
    ),
    (
        "move_own_tag_in",
        _WRITERS,
        lambda s, role: (
            update(TransactionTag).where(TransactionTag.transaction_id == s.own_transactions[role].id).values(transaction_id=s.expense.id)
        ),
    ),
    (
        "move_tag_out",
        _WRITERS,
        lambda s, role: (
            update(TransactionTag)
            .where(TransactionTag.transaction_id == s.linked_expense.id)
            .values(transaction_id=s.own_transactions[role].id)
        ),
    ),
    ("tag_with_an_unseen_tag", (), lambda s, _: insert(TransactionTag).values(transaction_id=s.expense.id, tag_id=s.private_tag.id)),
    (
        "swap_for_an_unseen_tag",
        (),
        lambda s, _: update(TransactionTag).where(TransactionTag.transaction_id == s.linked_expense.id).values(tag_id=s.private_tag.id),
    ),
    ("untag_transaction", _WRITERS, lambda s, _: delete(TransactionTag).where(TransactionTag.transaction_id == s.linked_expense.id)),
    (
        "link_refund",
        _WRITERS,
        lambda s, _: insert(TransactionLink).values(refund_transaction_id=s.refund.id, original_transaction_id=s.expense.id),
    ),
    ("edit_link", _WRITERS, lambda s, _: update(TransactionLink).values(original_transaction_id=s.expense.id)),
    ("unlink_refund", _WRITERS, lambda s, _: delete(TransactionLink)),
    # A refund on someone's own account may name an expense they can only read, as the link route allows
    (
        "link_own_refund",
        _WRITERS | {"reader"},
        lambda s, role: insert(TransactionLink).values(refund_transaction_id=s.own_transactions[role].id, original_transaction_id=s.expense.id),
    ),
    (
        "link_to_an_unseen_expense",
        (),
        lambda s, _: insert(TransactionLink).values(
            refund_transaction_id=s.refund.id, original_transaction_id=s.own_transactions["stranger"].id
        ),
    ),
)

# A budget shows its owner's spending from accounts the others can't open, so everything deciding which
# spending that is stays with the owner
_BUDGET_CHANGES = _cases(
    ("rename", _WRITERS, lambda s, _: update(BaseBudget).where(BaseBudget.id == s.base_budget.id).values(name="Mine")),
    ("repeat", {"owner"}, lambda s, _: update(BaseBudget).where(BaseBudget.id == s.base_budget.id).values(recurs=True)),
    ("archive", {"owner"}, lambda s, _: update(BaseBudget).where(BaseBudget.id == s.base_budget.id).values(is_archived=True)),
    ("delete", {"owner"}, lambda s, _: delete(BaseBudget).where(BaseBudget.id == s.base_budget.id)),
    ("add_in_the_owners_name", {"owner"}, lambda s, _: insert(BaseBudget).values(**_base_budget_values("New", s.users["owner"]))),
    (
        "add_period",
        {"owner"},
        lambda s, _: insert(Budget).values(
            base_budget_id=s.base_budget.id, period_start=date(2026, 4, 1), period_end=date(2026, 4, 30), overall_limit=1
        ),
    ),
    ("edit_period", _WRITERS, lambda s, _: update(Budget).values(overall_limit=1)),
    ("delete_period", {"owner"}, lambda s, _: delete(Budget)),
    (
        "track_category",
        {"owner"},
        lambda s, _: insert(BudgetTrackedCategory).values(
            base_budget_id=s.base_budget.id, category_id=s.other_category_id, added_at=date(2026, 1, 1)
        ),
    ),
    ("swap_category", {"owner"}, lambda s, _: update(BudgetTrackedCategory).values(category_id=s.other_category_id)),
    ("delete_tracked_category", {"owner"}, lambda s, _: delete(BudgetTrackedCategory)),
)

_GROUP_CHANGES = _cases(
    ("rename", _ADMINS, lambda s, _: update(Group).where(Group.id == s.group.id).values(name="Mine")),
    ("delete", {"owner"}, lambda s, _: delete(Group).where(Group.id == s.empty_group.id)),
    ("add_member", _ADMINS, lambda s, _: insert(GroupMember).values(group_id=s.group.id, user_id=s.users["stranger"])),
    ("add_admin", {"owner"}, lambda s, _: insert(GroupMember).values(group_id=s.group.id, user_id=s.users["stranger"], is_admin=True)),
    ("promote_themself", {"owner"}, lambda s, role: update(GroupMember).where(*_membership(s, role)).values(is_admin=True)),
    ("promote_another", {"owner"}, lambda s, _: update(GroupMember).where(*_membership(s, "guest")).values(is_admin=True)),
    # Moving an admin across needs both groups. The guest owns only the one gaining them, and the owner
    # only the one losing them
    (
        "move_an_admin_across",
        (),
        lambda s, _: update(GroupMember).where(*_membership(s, "co_admin")).values(group_id=s.guests_group.id),
    ),
    # The guest owns this group without being its admin
    (
        "remove_from_the_guests_group",
        {"guest", "writer"},
        lambda s, _: delete(GroupMember).where(GroupMember.group_id == s.guests_group.id, GroupMember.user_id == s.users["writer"]),
    ),
    ("remove_another", _ADMINS | {"guest"}, lambda s, _: delete(GroupMember).where(*_membership(s, "guest"))),
    ("remove_the_owner", {"owner"}, lambda s, _: delete(GroupMember).where(*_membership(s, "owner"))),
    ("leave", set(_ROLES) - {"stranger"}, lambda s, role: delete(GroupMember).where(*_membership(s, role))),
)


@pytest.mark.parametrize(("allowed", "build"), _ACCOUNT_CHANGES)
async def test_only_people_with_the_level_a_change_needs_change_a_shared_account(shared, allowed, build):
    """Read access changes nothing, write access changes the account and its transactions, and its owner keeps the rest"""
    assert await _roles_changing(shared, build) == allowed


@pytest.mark.parametrize(("allowed", "build"), _BUDGET_CHANGES)
async def test_only_people_with_the_level_a_change_needs_change_a_shared_budget(shared, allowed, build):
    """Read access changes nothing, write access changes the budget's name and limits, and the rest is its owner's"""
    assert await _roles_changing(shared, build) == allowed


_MONTHLY = {"recurrence_freq": RecurrenceFreq.MONTHLY, "recurrence_dom": 31}
_JANUARY = (date(2026, 1, 31), date(2026, 2, 27))
_FAR_AHEAD = (date(2099, 1, 31), date(2099, 2, 27))


@pytest.mark.parametrize(
    ("allowed", "schedule", "newest", "period"),
    [
        pytest.param(_WRITERS, _MONTHLY, _JANUARY, (date(2026, 2, 28), date(2026, 3, 30)), id="monthly_from_a_short_month"),
        pytest.param(
            _WRITERS, _MONTHLY, (date(2025, 12, 31), date(2026, 1, 30)), (date(2026, 1, 31), date(2026, 2, 27)), id="monthly_to_a_short_month"
        ),
        pytest.param(
            _WRITERS,
            _MONTHLY | {"instance_length": 3},
            (date(2025, 11, 30), date(2026, 2, 27)),
            (date(2026, 2, 28), date(2026, 5, 30)),
            id="every_three_months",
        ),
        pytest.param(
            _WRITERS,
            {"recurrence_freq": RecurrenceFreq.WEEKLY, "recurrence_weekday": 0, "instance_length": 2},
            (date(2026, 1, 5), date(2026, 1, 18)),
            (date(2026, 1, 19), date(2026, 2, 1)),
            id="every_two_weeks",
        ),
        pytest.param(
            _WRITERS,
            {"recurrence_freq": RecurrenceFreq.YEARLY, "recurrence_month": 2, "recurrence_dom": 29},
            (date(2022, 2, 28), date(2023, 2, 27)),
            (date(2023, 2, 28), date(2024, 2, 28)),
            id="yearly_into_a_leap_year",
        ),
        pytest.param({"owner"}, _MONTHLY, _JANUARY, (date(2026, 2, 28), date(2026, 3, 31)), id="ends_late"),
        pytest.param({"owner"}, _MONTHLY, _JANUARY, (date(2026, 2, 28), date(2026, 3, 29)), id="ends_early"),
        pytest.param({"owner"}, _MONTHLY, _JANUARY, (date(2026, 3, 31), date(2026, 4, 29)), id="skips_one"),
        pytest.param({"owner"}, _MONTHLY, _JANUARY, (date(2025, 12, 31), date(2026, 1, 30)), id="before_the_first"),
        pytest.param({"owner"}, _MONTHLY, _FAR_AHEAD, (date(2099, 2, 28), date(2099, 3, 30)), id="not_started"),
        pytest.param({"owner"}, _MONTHLY | {"recurs": False}, _JANUARY, (date(2026, 2, 28), date(2026, 3, 30)), id="one_off"),
        pytest.param({"owner"}, _MONTHLY | {"is_archived": True}, _JANUARY, (date(2026, 2, 28), date(2026, 3, 30)), id="archived"),
    ],
)
async def test_write_access_adds_only_the_next_period_the_schedule_makes_due(shared, allowed, schedule, newest, period):
    """Any other dates would show the owner's spending over a time they never chose, so they stay the owner's to add"""
    async with TestSession() as session:
        await session.execute(
            update(BaseBudget).where(BaseBudget.id == shared.base_budget.id).values(**{"recurs": True, "instance_length": 1} | schedule)
        )
        await session.execute(update(Budget).values(period_start=newest[0], period_end=newest[1]))

        # A later period of another budget says nothing about when this one's next is due
        later = {"period_start": date(2099, 6, 1), "period_end": date(2099, 6, 30), "overall_limit": 1}
        session.add(Budget(base_budget_id=shared.own_base_budgets["owner"].id, **later))
        await session.commit()
    start, end = period

    def add(_shared: _Shared, _role: str) -> Executable:
        return insert(Budget).values(base_budget_id=shared.base_budget.id, period_start=start, period_end=end, overall_limit=1)

    assert await _roles_changing(shared, add) == allowed


@pytest.mark.parametrize(
    ("owner_tz", "allowed"), [("Pacific/Kiritimati", _WRITERS), ("Etc/GMT+12", {"owner"})], ids=["begun", "still_the_day_before"]
)
async def test_write_access_waits_until_the_period_starts_for_the_owner(shared, owner_tz, allowed):
    """A period starting today on Kiritimati, a day ahead of the furthest-behind zone, is due only once it starts for the owner"""
    start = datetime.now(ZoneInfo("Pacific/Kiritimati")).date()
    week = timedelta(days=7)
    async with TestSession() as session:
        await session.execute(update(User).where(User.id == shared.users["owner"]).values(tz=owner_tz))
        weekly = {"recurs": True, "recurrence_freq": RecurrenceFreq.WEEKLY, "recurrence_weekday": start.weekday(), "instance_length": 1}
        await session.execute(update(BaseBudget).where(BaseBudget.id == shared.base_budget.id).values(**weekly))
        await session.execute(update(Budget).values(period_start=start - week, period_end=start - timedelta(days=1)))
        await session.commit()

    def add(_shared: _Shared, _role: str) -> Executable:
        end = start + week - timedelta(days=1)
        return insert(Budget).values(base_budget_id=shared.base_budget.id, period_start=start, period_end=end, overall_limit=1)

    assert await _roles_changing(shared, add) == allowed


@pytest.mark.parametrize("model", [AccountPermission, BudgetPermission], ids=["account", "budget"])
async def test_only_the_owner_changes_grants(shared, model):
    """Nobody else gives a grant, raises one or takes one away, whatever their level and whether they administer the group"""

    def give(s, _):
        return insert(model).values(**_grant(s, model, "guest", PermissionLevel.READ))

    def raise_own(s, role):
        return update(model).where(model.user_id == s.users[role]).values(level=PermissionLevel.WRITE)

    def raise_readers(s, _):
        return update(model).where(model.user_id == s.users["reader"]).values(level=PermissionLevel.WRITE)

    def take_away(s, _):
        return delete(model).where(model.user_id == s.users["reader"])

    assert await _roles_changing(shared, give) == {"owner"}, "giving a grant"
    assert await _roles_changing(shared, raise_own) == set(), "raising your own, which the owner doesn't have"
    assert await _roles_changing(shared, raise_readers) == {"owner"}, "raising another's"
    assert await _roles_changing(shared, take_away) == {"owner"}, "taking one away"

    # Only someone in the group can share through it, so the stranger isn't asked
    for role in set(_ROLES) - {"stranger"}:
        own = (
            {"account_id": shared.own_accounts[role].id} if model is AccountPermission else {"base_budget_id": shared.own_base_budgets[role].id}
        )
        grant = {**_grant(shared, model, "guest", PermissionLevel.READ), "owner_id": shared.users[role], **own}
        assert await _changes(shared.users[role], insert(model).values(**grant)), f"{role} giving one on something of their own"


@pytest.mark.parametrize(("allowed", "build"), _GROUP_CHANGES)
async def test_only_a_groups_admins_and_owner_change_it(shared, allowed, build):
    """A plain member can only leave, an admin manages plain members, and the rest is the owner's"""
    assert await _roles_changing(shared, build) == allowed


@pytest.mark.parametrize(
    ("model", "record", "fixed"),
    [
        (Account, "account", {"id", "owner_id"}),
        (BaseBudget, "base_budget", {"id", "owner_id"}),
        (Budget, "period", {"id", "base_budget_id", "period_start", "period_end"}),
        (Group, "group", {"id", "owner_id"}),
        (Transaction, "expense", {"id"}),
    ],
    ids=["account", "budget", "period", "group", "transaction"],
)
async def test_nobody_changes_who_owns_a_record_its_id_or_a_periods_dates(shared, model, record, fixed):
    """Even its owner can't hand a record over, give it another's id or move a budget's period, and can still change the rest"""

    async def set_again(columns):
        """Set columns to the values they hold, which needs the same permission as a new value"""
        async with _act_as(shared.users["owner"]) as session:
            values = {column: getattr(model, column) for column in columns}
            return (await session.execute(update(model).where(model.id == getattr(shared, record).id).values(values))).rowcount

    for column in fixed:
        with pytest.raises(ProgrammingError, match="permission denied for table"):
            await set_again([column])
    assert await set_again({column.key for column in model.__table__.columns} - fixed) == 1, "every other column"


@pytest.mark.parametrize(
    "build",
    [
        pytest.param(lambda account: _build_unlinked_link(account), id="account_link"),
        pytest.param(lambda account: _build_bank_transaction(account), id="bank_transaction"),
        pytest.param(lambda account: _build_pending_transaction(account, "P-1"), id="pending_transaction"),
        pytest.param(
            lambda account: BankHold(
                account_id=account.id,
                provider="fake",
                external_account_id="ACT-1",
                external_transaction_hash="h" * 64,
                hold_date=date(2026, 3, 4),
                description="CARD CHECK",
                observed_at=datetime(2026, 3, 4, 9, 0, tzinfo=UTC),
            ),
            id="hold",
        ),
    ],
)
async def test_only_people_with_write_access_file_bank_rows_on_a_shared_account(shared, build):
    """A bank row in the person's own name still needs write access to the account it's on"""

    def file(s, role):
        row = build(s.account)
        row.owner_id = s.users[role]
        columns = {column.key: getattr(row, column.key) for column in row.__table__.columns}
        return insert(type(row)).values({key: value for key, value in columns.items() if value is not None})

    assert await _roles_changing(shared, file) == _WRITERS


async def _is_free(model: type, row_id: uuid.UUID) -> bool:
    """Whether another session could take a row's lock right now"""
    async with TestSession() as session:
        query = select(model.id).where(model.id == row_id).with_for_update(skip_locked=True, key_share=True)
        return await session.scalar(query) is not None


@pytest.mark.parametrize("role", _ROLES)
async def test_only_people_with_write_access_reach_the_owners_bank_records_on_a_shared_account(shared, role):
    """Joint is linked and its expense came from the bank

    Someone who may change Joint learns the provider, the import start and that the bank sent the expense, holds
    the bank's record of it while changing it, and has it dismissed. Everyone else learns, holds and changes nothing
    """
    connection = await _commit_listed_connection(shared.users["owner"])
    link = _build_bank_link(shared.account, connection)
    record = _build_bank_transaction(shared.account, transaction=shared.expense)
    async with TestSession() as session:
        session.add_all([link, record])
        await session.commit()
    may_change = role in _WRITERS
    accounts, expenses = {"ids": [shared.account.id]}, {"ids": [shared.expense.id]}

    async with _act_as(shared.users[role]) as session:
        links = (await session.execute(text(f"SELECT * FROM {LIVE_BANK_LINKS}(:ids)"), accounts)).all()  # noqa: S608
        imported = (await session.scalars(text(f"SELECT {BANK_IMPORTED_TRANSACTION_IDS}(:ids)"), expenses)).all()
        await session.execute(text(f"SELECT {LOCK_BANK_IMPORTS}(:ids)"), expenses)
        record_is_free = await _is_free(BankTransaction, record.id)
        await session.execute(text(f"SELECT {RELEASE_BANK_IMPORTS}(:ids)"), expenses)
        account_is_free = await _is_free(Account, shared.account.id)
        await session.commit()

    assert links == ([(shared.account.id, link.provider, "Fake Bank", link.import_start)] if may_change else []), "the link"
    assert imported == ([shared.expense.id] if may_change else []), "what the bank sent"
    assert record_is_free != may_change, "holding the bank's record"
    assert account_is_free != may_change, "holding the account"
    assert await _is_dismissed(record.id) == may_change, "dismissing the bank's record"
    assert await _still_stored(record.id), "deleting the bank's record"


async def _marked_by(shared: _Shared, role: str, function: str, record_id: uuid.UUID) -> tuple[dict, dict] | None:
    """Return the people and groups whose figures one person's call marks changed, or nothing when it is refused"""
    async with _act_as(shared.users[role]) as session:
        try:
            await session.execute(text(f"SELECT {function}(:ids, :session_id)"), {"ids": [record_id], "session_id": _SESSION_ID})
        except ProgrammingError as error:
            assert "Not authorized to record a change" in str(error), error
            return None
        await session.commit()
    # Read past row-level security, since nobody sees another person's marker
    async with TestSession() as session:
        people = dict((await session.execute(select(UserCacheState.user_id, UserCacheState.last_changed_session_id))).all())
        groups = dict((await session.execute(select(GroupCacheState.group_id, GroupCacheState.last_changed_session_id))).all())
        await session.execute(delete(UserCacheState))
        await session.execute(delete(GroupCacheState))
        await session.commit()
    return people, groups


@pytest.mark.parametrize(
    ("function", "record", "allowed"),
    [(MARK_ACCOUNTS_CHANGED, "account", _WRITERS), (MARK_BASE_BUDGETS_CHANGED, "base_budget", _WRITERS)],
    ids=["account", "budget"],
)
async def test_only_people_who_may_change_a_record_mark_it_changed(shared, function, record, allowed):
    """Marking reaches the owner and the group, hides someone else's session from the owner, and is refused to everyone else"""
    record_id = getattr(shared, record).id
    for role in _ROLES:
        marked = await _marked_by(shared, role, function, record_id)
        if role not in allowed:
            assert marked is None, role
            continue
        seen_by_owner = _SESSION_ID if role == "owner" else None
        assert marked == ({shared.users["owner"]: seen_by_owner}, {shared.group.id: _SESSION_ID}), role


@pytest.mark.parametrize("role", ["guest", "writer"])
@pytest.mark.parametrize(
    ("function", "own"),
    [(MARK_ACCOUNTS_CHANGED, "own_accounts"), (MARK_BASE_BUDGETS_CHANGED, "own_base_budgets")],
    ids=["account", "budget"],
)
async def test_marking_is_refused_when_one_of_the_records_is_not_the_persons_to_change(shared, function, own, role):
    """Naming someone else's record or one that doesn't exist beside your own refuses the whole call, whatever else is shared with you"""
    records = getattr(shared, own)
    async with _act_as(shared.users[role]) as session:
        for other_id in (records["stranger"].id, uuid.uuid4()):
            with pytest.raises(ProgrammingError, match="Not authorized to record a change"):
                async with session.begin_nested():
                    await session.execute(
                        text(f"SELECT {function}(:ids, :session_id)"), {"ids": [records[role].id, other_id], "session_id": _SESSION_ID}
                    )


async def test_a_person_changes_everything_on_their_own_account_and_budget(shared):
    """Owning a record outright gives every change on it, with no group or grant involved"""
    user_id, account, transaction = shared.users["stranger"], shared.own_accounts["stranger"], shared.own_transactions["stranger"]
    budget_id = uuid.uuid4()
    async with _act_as(user_id) as session:
        statements = [
            update(Account).where(Account.id == account.id).values(name="Renamed"),
            insert(AccountBalanceSnapshot).values(account_id=account.id, dt=date(2026, 3, 5), balance=1),
            update(Transaction).where(Transaction.id == transaction.id).values(amount=1),
            delete(TransactionTag).where(TransactionTag.transaction_id == transaction.id),
            delete(Transaction).where(Transaction.id == transaction.id),
            insert(BaseBudget).values(id=budget_id, owner_id=user_id, name="Own", currency="CAD", recurrence_freq=RecurrenceFreq.MONTHLY),
            insert(Budget).values(base_budget_id=budget_id, **_PERIOD),
            update(BaseBudget).where(BaseBudget.id == budget_id).values(name="Renamed"),
            delete(BaseBudget).where(BaseBudget.id == budget_id),
            delete(Account).where(Account.id == account.id),
        ]
        for statement in statements:
            assert (await session.execute(statement)).rowcount == 1, str(statement)


async def test_a_reader_still_locks_the_shared_rows_a_change_of_their_own_depends_on(shared):
    """Recording a transfer or a refund against a shared row locks it, which needs no write access"""
    async with _act_as(shared.users["reader"]) as session:
        locked_account = await session.scalar(
            select(Account.id).where(Account.id == shared.account.id).with_for_update(read=True, key_share=True)
        )
        locked_expense = await session.scalar(select(Transaction.id).where(Transaction.id == shared.expense.id).with_for_update())

    assert locked_account == shared.account.id, "the account, as a transfer's other side"
    assert locked_expense == shared.expense.id, "the expense a refund names"


async def test_a_readers_edit_fails_rather_than_passing_unnoticed(shared):
    """An edit of a shared row someone can only read raises, so no caller takes it as saved"""
    async with _act_as(shared.users["reader"]) as session:
        with pytest.raises(ProgrammingError, match="row-level security"):
            await session.execute(update(Transaction).where(Transaction.id == shared.expense.id).values(amount=-1))
    async with _act_as(shared.users["reader"]) as session:
        with pytest.raises(ProgrammingError, match="row-level security"):
            await session.execute(update(Account).where(Account.id == shared.account.id).values(name="Mine"))
