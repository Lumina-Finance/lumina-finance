"""Seed the demo database with realistic demo data

Creates one demo user with WINDOW_MONTHS of trailing transactions, budgets,
and balance history, all anchored to the capture day supplied in
DEMO_PINNED_DAY rather than to the day the script runs. Repeated runs
therefore generate identical data, and no page ever shows an entry dated
after the day the captures are taken. The merchants and institutions it creates
are fictional. It reads the merchants that ship
with the app rather than creating them, and uses the shared Myself on the
transfers, card payments and balance adjustments a user pays nobody for

Existing rows for the demo user are deleted and regenerated on every run.
Reference data (currencies, system categories, system merchants) and any other
users' data are left untouched

This is development tooling and lives outside the backend package so it never
ships with the app. The browser demo's build runs it once, after the
migrations, and ships the database it leaves. The internal repository's demo
stack runs its own copy for the screenshots and the demo video, until it
moves to this one
"""

import asyncio
import calendar
import os
import random
from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import delete, or_, select

from app.database import create_migration_sessionmaker
from app.encryption import encrypt
from app.models import import_all_models
from app.models.account import (
    Account,
    AccountBalanceSnapshot,
    TaxAdvantagedCategory,
    TaxAdvantagedCategoryLimit,
)
from app.models.auth import AuthIdentity, PasswordCredential, TotpCredential
from app.models.bank_connection import (
    BankAccountLink,
    BankConnection,
    BankExternalAccount,
    BankImportKind,
    BankProviderRequest,
    ProviderRequestPurpose,
)
from app.models.bank_pending_transaction import BankPendingTransaction
from app.models.bank_sync_job import HEARTBEAT_ID, BankSyncHeartbeat
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition
from app.models.base import (
    ACCOUNT_KIND_BY_TYPE,
    AccountType,
    AuthProvider,
    CategoryKind,
    InstitutionStatus,
    RecurrenceFreq,
    TaxTreatment,
)
from app.models.budget import BaseBudget, Budget, BudgetTrackedCategory
from app.models.cache_state import UserCacheState
from app.models.category import Category
from app.models.currency import Currency
from app.models.group import Group
from app.models.institution import Institution
from app.models.merchant import Merchant
from app.models.saved_insights_range import SavedInsightsRange
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction
from app.models.transaction_link import TransactionLink
from app.models.user import User, UserRunwayAccount
from app.services.auth.password_helpers import hash_password
from app.services.bank_sync.transaction_hash import hash_bank_transaction_id
from app.services.budgets.periods import compute_period_end
from app.services.merchants.defaults import SELF_MERCHANT_NAME, SYSTEM_MERCHANT_NAMES

PASSWORD = "password"  # noqa: S105
DEMO_USER_EMAIL = "demo@example.com"
RNG_SEED = 42
WINDOW_MONTHS = 24

# Utility bills hover inside a band per season instead of sliding month to
# month, with winter heating the most expensive and summer the cheapest
UTILITY_SEASON_BANDS = (
    ((12, 1, 2), (1.35, 1.50)),
    ((3, 4, 5), (1.00, 1.15)),
    ((6, 7, 8), (0.80, 0.90)),
    ((9, 10, 11), (1.00, 1.15)),
)
UTILITY_FACTOR_RANGE_BY_MONTH = {month: band for months, band in UTILITY_SEASON_BANDS for month in months}

# December discretionary spending runs hotter than the rest of the year
HOLIDAY_SPIKE_MONTH = 12
HOLIDAY_SHOPPING_FACTOR = 1.8

# Mild upward price drift across the window so month-over-month trends slope
ANNUAL_DRIFT = 0.025

# Workday market move parameters give investment balances a gentle upward
# drift with realistic daily noise
DAILY_MARKET_DRIFT = 0.0004
DAILY_MARKET_VOLATILITY = 0.009

# Quarterly dividend yield and occasional realized gains for investment
# accounts, gains only because the demo story keeps realizations positive
QUARTERLY_DIVIDEND_YIELD_RANGE = (0.005, 0.007)
CAPITAL_GAIN_RANGE = (0.01, 0.04)
CAPITAL_GAINS_PER_YEAR = 3

# Environment variable holding the capture day, written by the make target
PINNED_DAY_VAR = "DEMO_PINNED_DAY"


def _pinned_day() -> date:
    """Read the capture day the whole run is anchored to

    Returns:
        The day the generated data ends on

    Raises:
        SystemExit: when the variable is unset or is not an ISO date
    """
    supplied = os.environ.get(PINNED_DAY_VAR)
    if not supplied:
        raise SystemExit(f"{PINNED_DAY_VAR} is required, as YYYY-MM-DD")
    try:
        return date.fromisoformat(supplied)
    except ValueError:
        raise SystemExit(f"{PINNED_DAY_VAR} must be an ISO date, got {supplied!r}") from None


# The seed, the pinned backend and the capture browser are handed the same day
# by the make target. Computing it here as well is what let them drift apart
TODAY = _pinned_day()

_window_anchor_months = TODAY.year * 12 + TODAY.month - 1 - (WINDOW_MONTHS - 1)
WINDOW_START = date(_window_anchor_months // 12, _window_anchor_months % 12 + 1, 1)

rng = random.Random(RNG_SEED)  # noqa: S311

# Bank sync as it stands a month after the demo user connected SimpleFIN and linked three
# accounts. The demo stack runs no bank sync worker, so the seed writes what a month of daily
# syncs would have left and nothing is ever sent to a provider
BANK_PROVIDER = "simplefin"
BANK_PROVIDER_NAME = "SimpleFIN"

# The host Settings shows for the connection, the Bridge's own
BANK_SERVER_HOST = "beta-bridge.simplefin.org"

# What stands in for the Access URL. Its host can never resolve, so even a worker pointed at
# this database by mistake could not send it anywhere
BANK_CREDENTIAL = "https://demo:demo@simplefin.invalid/simplefin"

# The bank login the three accounts sit under, named as the demo's own institution is so the
# two read as one bank
BANK_INSTITUTION_NAME = "Maplewood Bank"
BANK_INSTITUTION_KEY = "maplewood-bank.example"
BANK_LOGIN_KEY = "CON-5d1f0c7a2b9e4683"

# The demo accounts that follow a bank account, with the name and ID the provider lists each
# under
BANK_LINKED_ACCOUNTS = {
    "demo_chequing": ("Everyday Chequing (6412)", "ACT-8a41c06e5f7d2b93"),
    "demo_savings": ("High-Interest Savings (0957)", "ACT-3c9e12f8a6b04d75"),
    "demo_card": ("Platinum Rewards Visa (3308)", "ACT-e27b5a90c41d8f36"),
}

# The accounts were linked this long before the capture day, importing from the first of the
# month before, so the bank supplies about six weeks of each
BANK_LINKED_DAYS_AGO = 30
BANK_IMPORT_START = (TODAY.replace(day=1) - timedelta(days=1)).replace(day=1)
BANK_LINKED_AT = datetime.combine(TODAY - timedelta(days=BANK_LINKED_DAYS_AGO), time(23, 30), tzinfo=UTC)

# The latest daily sync, early on the capture day in the demo user's timezone. It is before
# midday UTC, where the pinned backend's clock starts, and before nine in the morning UTC, the
# earliest a capture browser's clock reads when its machine keeps UTC, so no screen ever shows
# a sync still to come as done
BANK_SYNC_TIME = time(8, 10)
BANK_LAST_SYNC = datetime.combine(TODAY, BANK_SYNC_TIME, tzinfo=UTC)
BANK_NEXT_SYNC = BANK_LAST_SYNC + timedelta(hours=24, minutes=12)

# How far past the capture day the worker's heartbeat is stamped. The app offers Sync now and
# linking only while the heartbeat is fresh by the backend's clock. That clock starts at the
# capture day each time the demo stack starts, and a stack is rebuilt long before this many days
BANK_HEARTBEAT_AHEAD = timedelta(days=30)

# How the bank words each merchant's transactions. A transfer, payment or anything else paid to
# nobody is worded from its note instead
BANK_DESCRIPTIONS = {
    "Brightline Studios": "BRIGHTLINE STUDIOS PAYROLL",
    "Fern Street Market": "FERN STREET MARKET #204",
    "Golden Pantry": "GOLDEN PANTRY TORONTO ON",
    "Noodle Junction": "NOODLE JUNCTION QUEEN ST W",
    "Delivery Dash": "DELIVERY DASH*ORDER",
    "City Transit": "CITY TRANSIT MONTHLY PASS",
    "Streamora": "STREAMORA.COM",
    "Melodine": "MELODINE PREMIUM",
    "Ironworks Gym": "IRONWORKS GYM MEMBERSHIP",
    "Shopporium": "SHOPPORIUM #0331",
    "Wellness Corner Pharmacy": "WELLNESS CORNER PHARMACY #12",
    "Parkside Property Management": "PARKSIDE PROPERTY MGMT RENT",
    "City Hydro": "CITY HYDRO PRE-AUTH PYMT",
    "City Water": "CITY WATER PRE-AUTH PYMT",
    "Nova Mobile": "NOVA MOBILE",
    "Skyline Internet": "SKYLINE INTERNET",
    "Clay & Kiln Studio": "CLAY & KILN STUDIO",
    "Harbour Inn": "HARBOUR INN TOBERMORY ON",
    "Nimbus Rides": "NIMBUS RIDES *TRIP",
    "Whitepine Savings": "INTEREST PAID",
}

# What the latest sync brought in and the demo user has not looked at yet, as account, days
# before the capture day, the bank's wording and the amount. They wait for review outside the
# ledger, so no total on any page counts them
BANK_ITEMS_AWAITING_REVIEW = [
    ("demo_card", 0, "WELLNESS CORNER PHARMACY #12", -1_827),
    ("demo_card", 1, "NOODLE JUNCTION QUEEN ST W", -2_385),
    ("demo_card", 1, "NIMBUS RIDES *TRIP", -1_640),
    ("demo_chequing", 1, "INTERAC E-TRANSFER FROM A MARTIN", 4_500),
]

# Card charges the bank has authorized and not yet posted, shown beside the account only
BANK_PENDING_ITEMS = [
    ("demo_card", "SHOPPORIUM.COM", -5_499),
    ("demo_card", "DELIVERY DASH*ORDER", -2_860),
]


def _add_months(day: date, months: int) -> date:
    """Return the date shifted by whole months with the day clamped to month length"""
    total_months = day.year * 12 + day.month - 1 + months
    year, month = total_months // 12, total_months % 12 + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def _month_index(day: date) -> int:
    """Return how many whole months the date sits past the window start"""
    return (day.year - WINDOW_START.year) * 12 + day.month - WINDOW_START.month


def _month_starts() -> list[date]:
    """Return the first day of every month in the window up to today"""
    return [_add_months(WINDOW_START, i) for i in range(WINDOW_MONTHS)]


def _monthly_dates(dom: int) -> list[date]:
    """Return one date per window month on the given day of month, capped at today"""
    dates = []
    for month_start in _month_starts():
        last_day = calendar.monthrange(month_start.year, month_start.month)[1]
        day = month_start.replace(day=min(dom, last_day))
        if day <= TODAY:
            dates.append(day)
    return dates


def _weekly_dates(weekday: int) -> list[date]:
    """Return every occurrence of the weekday between the window start and today"""
    day = WINDOW_START
    while day.weekday() != weekday:
        day += timedelta(days=1)
    dates = []
    while day <= TODAY:
        dates.append(day)
        day += timedelta(days=7)
    return dates


def _random_days(month_start: date, count: int) -> list[date]:
    """Return sorted random dates within one month, capped at today"""
    last_day = calendar.monthrange(month_start.year, month_start.month)[1]
    days = rng.sample(range(1, last_day + 1), min(count, last_day))
    return sorted(month_start.replace(day=day) for day in days if month_start.replace(day=day) <= TODAY)


def _seasonal_utility_amount(base: int, day: date) -> int:
    """Return a utility charge landing inside the date's seasonal band"""
    low, high = UTILITY_FACTOR_RANGE_BY_MONTH[day.month]
    return round(base * rng.uniform(low, high))


def _drift(day: date) -> float:
    """Return the cumulative price drift multiplier for a date in the window"""
    return 1 + ANNUAL_DRIFT * _month_index(day) / 12


def _vary(base: int, day: date, spread: float = 0.15) -> int:
    """Return the base amount with random variation and price drift applied"""
    return round(base * rng.uniform(1 - spread, 1 + spread) * _drift(day))


def _txn(user_id, account, day, merchant, category, amount, *, currency=None, fx_rate=None, notes=None):
    """Build a Transaction row in the account currency unless one is given

    Every row carries a merchant, because the app requires one on every transaction it creates
    or edits. Reading the id off it unguarded is what stops a row added later going without,
    since the column itself is still nullable and would take a null quietly
    """
    return Transaction(
        created_by_user_id=user_id,
        account_id=account.id,
        dt=day,
        merchant_id=merchant.id,
        category_id=category.id,
        amount=amount,
        currency=currency or account.currency,
        fx_rate=fx_rate,
        notes=notes,
    )


async def _delete_demo_data(db) -> None:
    """Delete every row belonging to the demo users so reruns start clean

    Deletes follow dependency order because several foreign keys do not
    cascade. Reference data and other users' rows are never touched
    """
    demo_users = select(User.id).where(User.email == DEMO_USER_EMAIL).scalar_subquery()
    demo_groups = select(Group.id).where(Group.owner_id.in_(demo_users)).scalar_subquery()
    demo_accounts = select(Account.id).where(or_(Account.owner_id.in_(demo_users), Account.group_id.in_(demo_groups))).scalar_subquery()
    demo_transactions = select(Transaction.id).where(Transaction.account_id.in_(demo_accounts)).scalar_subquery()

    # Transaction tags block the account cascade because their foreign key has no delete rule
    await db.execute(delete(TransactionTag).where(TransactionTag.transaction_id.in_(demo_transactions)))

    # Base budgets cascade to instances, tracked categories, and budget permissions
    await db.execute(
        delete(BaseBudget).where(
            or_(BaseBudget.owner_id.in_(demo_users), BaseBudget.group_id.in_(demo_groups)),
        )
    )

    # Accounts cascade to transactions, snapshots, and account permissions
    await db.execute(
        delete(Account).where(
            or_(Account.owner_id.in_(demo_users), Account.group_id.in_(demo_groups)),
        )
    )

    # Merchants must go before categories because default_category_id has no delete rule
    await db.execute(
        delete(Merchant).where(
            or_(Merchant.owner_id.in_(demo_users), Merchant.group_id.in_(demo_groups)),
        )
    )
    await db.execute(
        delete(Category).where(
            Category.is_system.is_(False),
            or_(Category.owner_id.in_(demo_users), Category.group_id.in_(demo_groups)),
        )
    )
    await db.execute(
        delete(Tag).where(
            or_(Tag.owner_id.in_(demo_users), Tag.group_id.in_(demo_groups)),
        )
    )
    await db.execute(
        delete(TaxAdvantagedCategory).where(
            TaxAdvantagedCategory.category_owner_user_id.in_(demo_users),
        )
    )

    # Groups cascade to memberships and group cache states
    await db.execute(delete(Group).where(Group.owner_id.in_(demo_users)))

    # Credential tables whose user foreign keys have no delete rule
    await db.execute(delete(AuthIdentity).where(AuthIdentity.user_id.in_(demo_users)))
    await db.execute(delete(PasswordCredential).where(PasswordCredential.user_id.in_(demo_users)))
    await db.execute(delete(TotpCredential).where(TotpCredential.user_id.in_(demo_users)))

    # Remaining per-user rows (sessions, tokens, runway picks, saved ranges,
    # cache state, recovery and reset artifacts) cascade from the user rows
    await db.execute(delete(User).where(User.email == DEMO_USER_EMAIL))


async def _load_reference_data(db):
    """Load currencies and system categories, failing loudly when they are missing"""
    currency_ids = set(
        (await db.execute(select(Currency.id).where(Currency.id.in_(("CAD", "USD"))))).scalars(),
    )
    missing_currencies = {"CAD", "USD"} - currency_ids
    if missing_currencies:
        msg = f"Missing currencies {sorted(missing_currencies)}, run scripts.seed_currencies first"
        raise RuntimeError(msg)

    system_categories = {
        category.name: category for category in (await db.execute(select(Category).where(Category.is_system.is_(True)))).scalars()
    }
    required = {
        "Groceries",
        "Dining",
        "Takeout",
        "Public Transit",
        "Ride Hailing",
        "Fuel",
        "Entertainment",
        "Shopping",
        "Electronics",
        "Personal Care",
        "Health",
        "Hobby",
        "Rent",
        "Electricity",
        "Water",
        "Propane/LNG",
        "Internet",
        "Phone Plan",
        "Insurance",
        "Travel",
        "Salary",
        "Freelance",
        "Interest",
        "Dividends",
        "Capital Gains",
        "Transfer",
        "Credit Card Payment",
        "Balance Adjustment",
        "Home Improvement",
    }
    missing_categories = required - set(system_categories)
    if missing_categories:
        msg = f"Missing system categories {sorted(missing_categories)}, run scripts.seed_categories first"
        raise RuntimeError(msg)
    return system_categories


async def _seed_institutions(db):
    """Insert the made-up institutions the demo accounts use, reusing rows that already exist"""
    # Names no real bank uses, so the demo never shows a real bank's name beside made-up money. They have
    # no website, so the app draws its own mark for a bank with no logo. For a made-up site, Google's
    # favicon service answers the logo lookup with a grey globe, and the app cannot tell that globe apart
    # from a logo
    wanted = [
        ("Maplewood Bank", "CA", ""),
        ("Harbourview Credit Union", "CA", ""),
        ("Northpeak Bank", "CA", ""),
    ]
    institutions = {}
    for name, country_code, website in wanted:
        existing = (
            await db.execute(
                select(Institution).where(
                    Institution.name == name,
                    Institution.country_code == country_code,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            existing = Institution(
                status=InstitutionStatus.CANONICAL,
                name=name,
                country_code=country_code,
                website=website,
            )
            db.add(existing)
        institutions[name] = existing
    await db.flush()
    return institutions


async def _seed_users(db):
    """Create the demo user with password credentials and a cache state row"""
    created_at = datetime.combine(WINDOW_START, datetime.min.time(), tzinfo=UTC)

    # No surname, so the navigation shows the account for what it is rather than
    # inventing a person
    demo = User(
        email=DEMO_USER_EMAIL,
        first_name="Demo",
        last_name=None,
        tz="America/Toronto",
        base_currency="CAD",
        created_at=created_at,
    )
    db.add(demo)
    await db.flush()

    db.add(
        AuthIdentity(
            user_id=demo.id,
            auth_provider=AuthProvider.PASSWORD,
            email_verified=True,
            email_verified_at=created_at,
        )
    )
    db.add(
        PasswordCredential(
            user_id=demo.id,
            password_hash=await hash_password(PASSWORD),
            password_algo="argon2id",  # noqa: S106
        )
    )
    db.add(UserCacheState(user_id=demo.id))
    await db.flush()
    return {"demo": demo}


async def _seed_categories(db, users, system_categories):
    """Create custom personal categories alongside the system set

    Demo transactions mostly use system categories because signup no longer
    copies a personal set, so custom categories exist only to exercise the
    custom-category surfaces in the app. Group transactions use system
    categories too because the app never lists group-scoped categories, so
    seeding them would render as unresolvable ids in every picker and label
    """
    categories = {
        "system": system_categories,
        "demo": {
            "Pottery Studio": Category(
                owner_id=users["demo"].id,
                name="Pottery Studio",
                kind=CategoryKind.EXPENSE,
                icon="🏺",
            ),
        },
    }
    db.add_all(categories["demo"].values())
    await db.flush()
    return categories


async def _seed_merchants(db, users, categories):
    """Create the fictional personal merchants and load the ones that ship with the app

    The shipped merchants are read rather than created. They belong to nobody, they carry the
    meaning the whole app gives them, and a personal row of the same name would show up beside
    the shipped one instead of replacing it

    Raises:
        RuntimeError: A merchant that ships with the app is missing from the database
    """
    system = categories["system"]
    demo = users["demo"]

    def merchant(owner, name, default_category):
        return Merchant(
            owner_id=owner.id,
            name=name,
            default_category_id=default_category.id if default_category is not None else None,
        )

    merchants = {
        "demo": {
            name: merchant(demo, name, default)
            for name, default in [
                ("Brightline Studios", system["Salary"]),
                ("Fern Street Market", system["Groceries"]),
                ("Golden Pantry", system["Groceries"]),
                ("Noodle Junction", system["Dining"]),
                ("Delivery Dash", system["Takeout"]),
                ("City Transit", system["Public Transit"]),
                ("Streamora", system["Entertainment"]),
                ("Melodine", system["Entertainment"]),
                ("Ironworks Gym", system["Health"]),
                ("Shopporium", system["Shopping"]),
                ("Wellness Corner Pharmacy", system["Personal Care"]),
                ("Parkside Property Management", system["Rent"]),
                ("City Hydro", system["Electricity"]),
                ("City Water", system["Water"]),
                ("Nova Mobile", system["Phone Plan"]),
                ("Skyline Internet", system["Internet"]),
                ("Clay & Kiln Studio", categories["demo"]["Pottery Studio"]),
                ("Harbour Inn", system["Travel"]),
                ("Nimbus Rides", system["Ride Hailing"]),
                ("Whitepine Savings", system["Interest"]),
                ("Kestrel Funds", system["Dividends"]),
            ]
        },
    }
    db.add_all(list(merchants["demo"].values()))
    await db.flush()

    shipped = {
        merchant_row.name: merchant_row for merchant_row in (await db.execute(select(Merchant).where(Merchant.is_system.is_(True)))).scalars()
    }
    missing = set(SYSTEM_MERCHANT_NAMES) - set(shipped)
    if missing:
        msg = f"Missing system merchants {sorted(missing)}, run scripts.seed_merchants first"
        raise RuntimeError(msg)

    merchants["system"] = shipped
    return merchants


async def _seed_tags(db, users):
    """Create personal tags used to label recurring and trip spending"""
    tags = {
        "demo": Tag(owner_id=users["demo"].id, name="recurring"),
        "demo_vacation": Tag(owner_id=users["demo"].id, name="vacation"),
    }
    db.add_all(tags.values())
    await db.flush()
    return tags


async def _seed_tax_advantaged_categories(db, users):
    """Create the TFSA and RRSP tax-advantaged categories with per-year limits

    Accrued totals start at a plausible pre-window base and are topped up after
    transaction generation so stored accruals match the generated transfers
    """
    # Lifetime TFSA room matches the cumulative federal limit for someone
    # eligible since 2009, and the base accruals represent pre-window savings
    tfsa = TaxAdvantagedCategory(
        category_owner_user_id=users["demo"].id,
        name="TFSA",
        tax_treatment=TaxTreatment.TAX_FREE,
        currency="CAD",
        lifetime_contribution_limit=10_200_000,
        accrued_contributions=2_000_000,
    )
    rrsp = TaxAdvantagedCategory(
        category_owner_user_id=users["demo"].id,
        name="RRSP",
        tax_treatment=TaxTreatment.TAX_DEFERRED,
        currency="CAD",
        lifetime_contribution_limit=None,
        accrued_contributions=900_000,
    )

    # The FHSA carries the federal forty thousand dollar lifetime cap
    fhsa = TaxAdvantagedCategory(
        category_owner_user_id=users["demo"].id,
        name="FHSA",
        tax_treatment=TaxTreatment.TAX_FREE,
        currency="CAD",
        lifetime_contribution_limit=4_000_000,
        accrued_contributions=550_000,
    )
    db.add_all([tfsa, rrsp, fhsa])
    await db.flush()

    # The TFSA annual limit is the federal one, while the RRSP limit is 18
    # percent of the seeded salary rather than the statutory maximum, matching
    # how personal RRSP room actually works
    limits = {}
    for year in range(WINDOW_START.year, TODAY.year + 1):
        limits[("tfsa", year)] = TaxAdvantagedCategoryLimit(
            tax_advantaged_category_id=tfsa.id,
            year=year,
            contribution_limit=700_000,
            withdrawal_limit=None,
        )
        limits[("rrsp", year)] = TaxAdvantagedCategoryLimit(
            tax_advantaged_category_id=rrsp.id,
            year=year,
            contribution_limit=1_080_000,
            withdrawal_limit=None,
        )

        # The FHSA annual limit is the federal eight thousand dollars
        limits[("fhsa", year)] = TaxAdvantagedCategoryLimit(
            tax_advantaged_category_id=fhsa.id,
            year=year,
            contribution_limit=800_000,
            withdrawal_limit=None,
        )
    db.add_all(limits.values())
    await db.flush()
    return {"tfsa": tfsa, "rrsp": rrsp, "fhsa": fhsa, "limits": limits}


async def _seed_accounts(db, users, institutions, tax_advantaged):
    """Create the demo user's personal accounts"""
    demo = users["demo"]
    created_at = datetime.combine(WINDOW_START, datetime.min.time().replace(hour=12), tzinfo=UTC)

    def account(name, account_type, *, owner, institution=None, tax_advantaged_category=None, credit_limit=None, currency="CAD"):
        return Account(
            owner_id=owner.id,
            account_kind=ACCOUNT_KIND_BY_TYPE[account_type],
            account_type=account_type,
            tax_advantaged_category_id=(tax_advantaged_category.id if tax_advantaged_category is not None else None),
            name=name,
            institution_id=institution.id if institution is not None else None,
            currency=currency,
            credit_limit=credit_limit,
            created_at=created_at,
        )

    accounts = {
        "demo_chequing": account(
            "Everyday Chequing",
            AccountType.CHECKING,
            owner=demo,
            institution=institutions["Maplewood Bank"],
        ),
        "demo_savings": account(
            "High-Interest Savings",
            AccountType.SAVINGS,
            owner=demo,
            institution=institutions["Maplewood Bank"],
        ),
        "demo_old_savings": account(
            "Vacation Fund",
            AccountType.SAVINGS,
            owner=demo,
            institution=institutions["Maplewood Bank"],
        ),
        "demo_tfsa": account(
            "TFSA Investments",
            AccountType.INVESTMENT,
            owner=demo,
            institution=institutions["Northpeak Bank"],
            tax_advantaged_category=tax_advantaged["tfsa"],
        ),
        "demo_rrsp": account(
            "RRSP Investments",
            AccountType.INVESTMENT,
            owner=demo,
            institution=institutions["Northpeak Bank"],
            tax_advantaged_category=tax_advantaged["rrsp"],
        ),
        "demo_fhsa": account(
            "FHSA Savings",
            AccountType.SAVINGS,
            owner=demo,
            institution=institutions["Northpeak Bank"],
            tax_advantaged_category=tax_advantaged["fhsa"],
        ),
        "demo_usd": account(
            "US Dollar Chequing",
            AccountType.CHECKING,
            owner=demo,
            institution=institutions["Maplewood Bank"],
            currency="USD",
        ),
        "demo_card": account(
            "Platinum Rewards Card",
            AccountType.CREDIT_CARD,
            owner=demo,
            institution=institutions["Maplewood Bank"],
            credit_limit=800_000,
        ),
    }
    db.add_all(accounts.values())
    await db.flush()
    return accounts


def _starting_balance_transactions(users, accounts, system, merchants):
    """Build the starting-balance adjustments that open each account's history"""
    demo = users["demo"]
    adjustment = system["Balance Adjustment"]

    # The app writes its own balance adjustments against the shared merchant, so the openings
    # carry the same one rather than a fictional payer nobody paid
    myself = merchants["system"][SELF_MERCHANT_NAME]

    # Investment openings stay a modest share of total assets so the volatile
    # portion of net worth remains realistic for this income level
    openings = [
        (demo, accounts["demo_chequing"], 300_000),
        (demo, accounts["demo_savings"], 2_500_000),
        (demo, accounts["demo_old_savings"], 400_000),
        (demo, accounts["demo_tfsa"], 800_000),
        (demo, accounts["demo_rrsp"], 400_000),
        (demo, accounts["demo_fhsa"], 600_000),
        (demo, accounts["demo_usd"], 40_000),
    ]
    return [_txn(user.id, account, WINDOW_START, myself, adjustment, amount, notes="Starting balance") for user, account, amount in openings]


def _demo_transactions(users, accounts, categories, merchants, tags, contributions):
    """Build the demo user's year of personal activity"""
    demo = users["demo"]
    system, merch = categories["system"], merchants["demo"]

    # What the app itself puts on a movement between your own accounts, so the demo's transfers
    # read the way a real instance's do rather than showing a fictional payee
    myself = merchants["system"][SELF_MERCHANT_NAME]
    chequing, card = accounts["demo_chequing"], accounts["demo_card"]
    usd_chequing = accounts["demo_usd"]
    savings = accounts["demo_savings"]
    tfsa, rrsp, fhsa = accounts["demo_tfsa"], accounts["demo_rrsp"], accounts["demo_fhsa"]
    old_savings = accounts["demo_old_savings"]
    txns, tag_pairs, refund_pairs = [], [], []

    def add(txn, tag=None):
        txns.append(txn)
        if tag is not None:
            tag_pairs.append((txn, tag.id))

    # Monthly salary on the first workday of each month with a raise partway through
    for month_start in _month_starts():
        payday = _next_workday(month_start)
        if payday > TODAY:
            continue
        base = 500_000 if _month_index(payday) < WINDOW_MONTHS // 2 else 522_000
        add(
            _txn(demo.id, chequing, payday, merch["Brightline Studios"], system["Salary"], base, notes="Monthly salary"),
            tags["demo"],
        )

    # Rent on the first of each month
    for day in _monthly_dates(1):
        add(
            _txn(demo.id, chequing, day, merch["Parkside Property Management"], system["Rent"], -165_000, notes="Monthly rent"),
            tags["demo"],
        )

    # Seasonal hydro bill on the first of the month
    for day in _monthly_dates(1):
        add(
            _txn(demo.id, chequing, day, merch["City Hydro"], system["Electricity"], -_seasonal_utility_amount(12_000, day)),
            tags["demo"],
        )

    # Water bill on the first of the month, a flat rate so utility costs move
    # only with the seasons
    for day in _monthly_dates(1):
        add(
            _txn(demo.id, chequing, day, merch["City Water"], system["Water"], -3_500),
            tags["demo"],
        )

    # Fixed recurring bills and subscriptions
    for dom, merchant, category, base in [
        (2, merch["City Transit"], system["Public Transit"], -15_600),
        (5, merch["Ironworks Gym"], system["Health"], -5_000),
        (8, merch["Nova Mobile"], system["Phone Plan"], -4_500),
        (8, merch["Skyline Internet"], system["Internet"], -6_500),
        (10, merch["Streamora"], system["Entertainment"], -1_649),
        (12, merch["Melodine"], system["Entertainment"], -1_099),
        (15, merch["Clay & Kiln Studio"], categories["demo"]["Pottery Studio"], -8_000),
    ]:
        for day in _monthly_dates(dom):
            add(_txn(demo.id, card, day, merchant, category, base), tags["demo"])

    # A partial refund for the pinned day's studio charge, linked to it, so the transactions
    # screenshot shows the link marker among its first rows
    studio_charge = next(
        txn for txn in txns if txn.dt == TODAY and txn.merchant_id == merch["Clay & Kiln Studio"].id and txn.account_id == card.id
    )
    studio_refund = _txn(
        demo.id, card, TODAY, merch["Clay & Kiln Studio"], categories["demo"]["Pottery Studio"], 2_500, notes="Credit for a cracked mug"
    )
    txns.append(studio_refund)
    refund_pairs.append((studio_refund, studio_charge))

    # An order with part of it returned, both recorded and left unlinked, so the demo video has
    # a refund to link. Appending them directly keeps the random draws below unchanged
    txns.append(
        _txn(demo.id, card, TODAY - timedelta(days=2), merch["Shopporium"], system["Shopping"], -8_949, notes="Desk lamp and bookshelf")
    )
    txns.append(_txn(demo.id, card, TODAY, merch["Shopporium"], system["Shopping"], 3_450, notes="Returned the bookshelf"))

    # Weekly Saturday grocery runs on the card
    for day in _weekly_dates(5):
        merchant = rng.choice([merch["Fern Street Market"], merch["Golden Pantry"]])
        add(_txn(demo.id, card, day, merchant, system["Groceries"], -_vary(11_500, day)))

    # Dining and takeout a few times a month
    for month_start in _month_starts():
        for day in _random_days(month_start, 5):
            if rng.random() < 0.4:
                add(_txn(demo.id, card, day, merch["Delivery Dash"], system["Takeout"], -_vary(4_200, day)))
            else:
                add(_txn(demo.id, card, day, merch["Noodle Junction"], system["Dining"], -_vary(6_000, day)))

    # Shopping with a December holiday spike
    for month_start in _month_starts():
        count = 5 if month_start.month == HOLIDAY_SPIKE_MONTH else 3
        factor = HOLIDAY_SHOPPING_FACTOR if month_start.month == HOLIDAY_SPIKE_MONTH else 1.0
        for day in _random_days(month_start, count):
            merchant = rng.choice([merch["Shopporium"], merch["Wellness Corner Pharmacy"]])
            category = system["Shopping"] if merchant.name == "Shopporium" else system["Personal Care"]
            add(_txn(demo.id, card, day, merchant, category, -round(_vary(7_500, day) * factor)))

    # Occasional ride hailing
    for month_start in _month_starts():
        for day in _random_days(month_start, 2):
            add(_txn(demo.id, card, day, merch["Nimbus Rides"], system["Ride Hailing"], -_vary(2_200, day), notes="Ride home"))

    # Monthly deposit into the high-interest savings cushion, both legs
    for day in _monthly_dates(12):
        add(_txn(demo.id, chequing, day, myself, system["Transfer"], -30_000, notes="Savings deposit"))
        add(_txn(demo.id, savings, day, myself, system["Transfer"], 30_000, notes="From chequing"))

    # Quarterly savings interest
    for month_start in _month_starts()[2::3]:
        day = month_start.replace(day=28)
        if day <= TODAY:
            add(_txn(demo.id, savings, day, merch["Whitepine Savings"], system["Interest"], _vary(1_400, day), notes="Quarterly interest"))

    # Monthly TFSA contribution, both transfer legs
    for day in _monthly_dates(20):
        add(_txn(demo.id, chequing, day, myself, system["Transfer"], -40_000, notes="TFSA contribution"))
        add(_txn(demo.id, tfsa, day, myself, system["Transfer"], 40_000, notes="Contribution from chequing"))
        contributions["tfsa"][day.year] += 40_000

    # Monthly RRSP contribution, both transfer legs
    for day in _monthly_dates(25):
        add(_txn(demo.id, chequing, day, myself, system["Transfer"], -25_000, notes="RRSP contribution"))
        add(_txn(demo.id, rrsp, day, myself, system["Transfer"], 25_000, notes="Contribution from chequing"))
        contributions["rrsp"][day.year] += 25_000

    # Monthly FHSA contribution, both transfer legs
    for day in _monthly_dates(22):
        add(_txn(demo.id, chequing, day, myself, system["Transfer"], -30_000, notes="FHSA contribution"))
        add(_txn(demo.id, fhsa, day, myself, system["Transfer"], 30_000, notes="Contribution from chequing"))
        contributions["fhsa"][day.year] += 30_000

    # Quarterly FHSA savings interest
    for month_start in _month_starts()[2::3]:
        day = month_start.replace(day=28)
        if day <= TODAY:
            add(_txn(demo.id, fhsa, day, merch["Whitepine Savings"], system["Interest"], _vary(600, day), notes="Quarterly interest"))

    # The vacation fund drains into chequing for six months, then archives
    for day in _monthly_dates(5)[:6]:
        add(_txn(demo.id, old_savings, day, myself, system["Transfer"], -60_000, notes="Move savings to chequing"))
        add(_txn(demo.id, chequing, day, myself, system["Transfer"], 60_000, notes="From vacation fund"))

    # One week-long trip four months ago paid in US dollars on the card
    trip_month = _add_months(TODAY.replace(day=1), -4)
    trip_start = trip_month.replace(day=10)
    for offset, merchant, category, amount in [
        (0, merch["Harbour Inn"], system["Travel"], -68_000),
        (2, merch["Noodle Junction"], system["Dining"], -9_500),
        (4, merch["Harbour Inn"], system["Travel"], -12_000),
    ]:
        day = trip_start + timedelta(days=offset)
        add(
            _txn(demo.id, card, day, merchant, category, amount, currency="USD", fx_rate=1.36, notes="Trip to Seattle"),
            tags["demo_vacation"],
        )

    # The US dollar account is topped up before the trip and spent from
    # directly in its own currency, so the two transfer legs carry the
    # exchange rate implicitly through their differing amounts
    funding_day = trip_month.replace(day=3)
    add(_txn(demo.id, chequing, funding_day, myself, system["Transfer"], -136_000, notes="USD purchase for trip"))
    add(_txn(demo.id, usd_chequing, funding_day, myself, system["Transfer"], 100_000, notes="Funded from chequing"))
    trip_spending = [
        (1, merch["Noodle Junction"], system["Dining"], -9_500),
        (3, merch["Shopporium"], system["Shopping"], -7_200),
    ]
    for offset, merchant, category, amount in trip_spending:
        add(
            _txn(demo.id, usd_chequing, trip_start + timedelta(days=offset), merchant, category, amount, notes="Trip to Seattle"),
            tags["demo_vacation"],
        )

    # A weekend getaway this month backs the one-off budget, with the first
    # charge pinned to the first of the month so the budget always shows
    # utilization no matter how early in the month the seed runs
    getaway_days = [TODAY.replace(day=1)]
    if TODAY.day > 1:
        getaway_days.append(TODAY.replace(day=rng.randint(2, TODAY.day)))
    for day in getaway_days:
        add(_txn(demo.id, card, day, merch["Harbour Inn"], system["Travel"], -_vary(14_000, day), notes="Weekend getaway"))

    return txns, tag_pairs, refund_pairs


def _archive_old_savings(users, accounts, categories, merchants, txns):
    """Archive the drained vacation fund by zeroing its residual balance

    Mirrors the app's archive flow, which books a balance adjustment for the
    remaining balance and stamps the account archived
    """
    demo = users["demo"]
    account = accounts["demo_old_savings"]
    archive_day = _add_months(WINDOW_START, 6).replace(day=15)
    residual = sum(t.amount for t in txns if t.account_id == account.id)
    archive_txn = _txn(
        demo.id,
        account,
        archive_day,
        merchants["system"][SELF_MERCHANT_NAME],
        categories["system"]["Balance Adjustment"],
        -residual,
        notes="Account archived",
    )
    account.is_archived = True
    return [archive_txn]


def _previous_workday(day: date) -> date:
    """Return the date itself or the preceding Friday when it falls on a weekend"""
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


def _next_workday(day: date) -> date:
    """Return the date itself or the following Monday when it falls on a weekend"""
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return day


def _investment_activity(users, accounts, categories, merchants, txns):
    """Build workday market moves, quarterly dividends, and occasional gains

    Proportional daily adjustments with a slight upward bias make investment
    balances wiggle like real portfolios, dividends arrive quarterly, and a
    few realized capital gains land through the year. Weekends are skipped
    because markets are closed, and every amount is sized against the balance
    the account actually holds that day
    """
    system = categories["system"]

    # The fund pays the income, and the shared merchant carries the market moves the seed books
    # for itself. The app puts that merchant on a balance adjustment it writes too
    merch = merchants["demo"]
    myself = merchants["system"][SELF_MERCHANT_NAME]
    holdings = [
        (users["demo"], accounts["demo_tfsa"]),
        (users["demo"], accounts["demo_rrsp"]),
    ]

    # Dividends pay mid-month at the end of each quarter of the window
    dividend_days = {_previous_workday(month_start.replace(day=15)) for month_start in _month_starts()[2::3]}

    activity = []
    for user, account in holdings:
        deltas = defaultdict(int)
        for txn in txns:
            if txn.account_id == account.id:
                deltas[txn.dt] += txn.amount

        gain_days = {
            _previous_workday(month_start.replace(day=rng.randint(1, 28)))
            for month_start in rng.sample(_month_starts(), CAPITAL_GAINS_PER_YEAR * WINDOW_MONTHS // 12)
        }

        # Walk the window with a running balance so each move is proportional
        # to what the account actually holds that day
        balance = 0
        day = WINDOW_START
        while day <= TODAY:
            balance += deltas[day]
            if day.weekday() < 5 and balance > 0:
                if day in dividend_days:
                    dividend = round(balance * rng.uniform(*QUARTERLY_DIVIDEND_YIELD_RANGE))
                    activity.append(
                        _txn(user.id, account, day, merch["Kestrel Funds"], system["Dividends"], dividend, notes="Quarterly dividend"),
                    )
                    balance += dividend
                if day in gain_days:
                    gain = round(balance * rng.uniform(*CAPITAL_GAIN_RANGE))
                    activity.append(
                        _txn(user.id, account, day, merch["Kestrel Funds"], system["Capital Gains"], gain, notes="Realized gain"),
                    )
                    balance += gain
                move = round(balance * rng.gauss(DAILY_MARKET_DRIFT, DAILY_MARKET_VOLATILITY))
                if move != 0:
                    activity.append(
                        _txn(user.id, account, day, myself, system["Balance Adjustment"], move, notes="Market value change"),
                    )
                    balance += move
            day += timedelta(days=1)
    return activity


def _credit_card_payments(users, accounts, categories, merchants, txns):
    """Build monthly card payments that settle the previous month's card spend

    Ties each payment to the actual statement balance so card balances stay
    bounded and the payment amounts look like a real autopay setup
    """
    system = categories["system"]

    # Both legs move money between the user's own accounts, so they carry the shared merchant
    myself = merchants["system"][SELF_MERCHANT_NAME]
    cards = [
        (users["demo"], accounts["demo_chequing"], accounts["demo_card"]),
    ]
    payments = []
    for user, chequing, card in cards:
        spend_by_month = defaultdict(int)
        for txn in txns:
            if txn.account_id == card.id:
                # Statement balances are in the card currency, so convert any
                # foreign-currency charges at their booked rate
                amount = txn.amount
                if txn.fx_rate is not None:
                    amount = round(amount * float(txn.fx_rate))
                spend_by_month[txn.dt.replace(day=1)] += amount

        for month_start, spend in sorted(spend_by_month.items()):
            payment_day = _add_months(month_start, 1).replace(day=25)
            if payment_day > TODAY or spend >= 0:
                continue
            payments.append(
                _txn(
                    user.id,
                    chequing,
                    payment_day,
                    myself,
                    system["Credit Card Payment"],
                    spend,
                    notes="Card payment",
                )
            )
            payments.append(
                _txn(
                    user.id,
                    card,
                    payment_day,
                    myself,
                    system["Credit Card Payment"],
                    -spend,
                    notes="Payment received",
                )
            )
    return payments


def _balance_snapshots(accounts, txns):
    """Build daily balance snapshots matching the app's maintenance convention

    One row per account day with activity carrying the running balance, plus a
    zero anchor on the creation day for accounts with no opening transaction
    """
    daily_deltas = defaultdict(lambda: defaultdict(int))
    for txn in txns:
        amount = txn.amount
        if txn.fx_rate is not None:
            amount = round(amount * float(txn.fx_rate))
        daily_deltas[txn.account_id][txn.dt] += amount

    snapshots = []
    for account in accounts.values():
        deltas = daily_deltas[account.id]
        if WINDOW_START not in deltas:
            snapshots.append(AccountBalanceSnapshot(account_id=account.id, dt=WINDOW_START, balance=0))
        balance = 0
        for day in sorted(deltas):
            balance += deltas[day]
            snapshots.append(AccountBalanceSnapshot(account_id=account.id, dt=day, balance=balance))
    return snapshots


def _bank_description(txn, merchant_names):
    """Return a ledger row's wording as the bank sends it: the merchant's, or its note for a row paid to nobody"""
    merchant_name = merchant_names.get(txn.merchant_id)
    return BANK_DESCRIPTIONS.get(merchant_name) or (txn.notes or merchant_name).upper()


def _bank_received_at(day: date) -> datetime:
    """Return when the bank's record of a day reached the app: the first import, or the daily sync after it"""
    if day <= BANK_LINKED_AT.date():
        return BANK_LINKED_AT
    return min(BANK_LAST_SYNC, datetime.combine(day + timedelta(days=1), BANK_SYNC_TIME, tzinfo=UTC))


async def _seed_bank_sync(db, users, accounts, merchants, txns):
    """Create the SimpleFIN connection, its three links and what a month of daily syncs left

    From the import start on, a linked account's days belong to the bank, so every ledger row
    the seed dated there becomes a bank transaction the user approved. A few newer ones wait
    for review, and each bank balance is the ledger's plus what approving those would add, so
    no account offers a balance match

    Args:
        db: Session holding the flushed transactions
        users: The demo user
        accounts: The demo accounts by key
        merchants: The demo and shipped merchants
        txns: Every ledger row the seed built, flushed so each has its ID

    Returns:
        How many bank transactions were approved and how many wait for review

    Raises:
        RuntimeError: A linked account holds a foreign-currency row on a day the bank supplies,
            whose bank amount the seed does not work out
    """
    demo = users["demo"]
    merchant_names = {merchant.id: merchant.name for group in merchants.values() for merchant in group.values()}

    connection = BankConnection(
        owner_id=demo.id,
        provider=BANK_PROVIDER,
        provider_name=BANK_PROVIDER_NAME,
        credential_encrypted=encrypt(BANK_CREDENTIAL),
        server_host=BANK_SERVER_HOST,
        created_at=BANK_LINKED_AT - timedelta(minutes=5),
        discovered_at=BANK_LAST_SYNC - timedelta(days=2),
        next_sync_at=BANK_NEXT_SYNC,
        last_success_at=BANK_LAST_SYNC,
    )
    db.add(connection)
    await db.flush()

    # The one request the latest sync sent, the only one inside the 24 hours the Settings meter counts
    db.add(
        BankProviderRequest(
            owner_id=demo.id,
            connection_id=connection.id,
            requested_at=BANK_LAST_SYNC,
            purpose=ProviderRequestPurpose.SYNC,
        )
    )

    # One row for the whole deployment rather than the demo user's, so it is replaced, not added
    await db.merge(BankSyncHeartbeat(id=HEARTBEAT_ID, last_scan_at=BANK_LAST_SYNC + BANK_HEARTBEAT_AHEAD))

    sequence = 0

    def bank_transaction(account, external_id, day, description, amount, *, ledger_row=None):
        nonlocal sequence
        sequence += 1
        received_at = BANK_LAST_SYNC if ledger_row is None else _bank_received_at(day)
        return BankTransaction(
            owner_id=demo.id,
            account_id=account.id,
            provider=BANK_PROVIDER,
            external_account_id=external_id,
            external_transaction_hash=hash_bank_transaction_id(BANK_PROVIDER, external_id, f"TRN-{sequence:08d}"),
            disposition=(BankTransactionDisposition.AWAITING_REVIEW if ledger_row is None else BankTransactionDisposition.ACCEPTED),
            transaction_id=ledger_row.id if ledger_row is not None else None,
            observed_date=day,
            observed_amount=amount,
            # SimpleFIN sends one free text per transaction, kept as both its name and its note
            description=description,
            note=description,
            observed_at=received_at,
            received_at=received_at,
            aligned_date=day if ledger_row is not None else None,
            aligned_amount=amount if ledger_row is not None else None,
        )

    approved, waiting = [], []
    for key, (bank_account_name, external_id) in BANK_LINKED_ACCOUNTS.items():
        account = accounts[key]
        account_rows = [txn for txn in txns if txn.account_id == account.id]
        supplied_rows = [txn for txn in account_rows if txn.dt >= BANK_IMPORT_START]
        if any(txn.fx_rate is not None for txn in supplied_rows):
            msg = f"{account.name} holds a foreign-currency row on a day its bank supplies"
            raise RuntimeError(msg)

        approved.extend(
            bank_transaction(account, external_id, txn.dt, _bank_description(txn, merchant_names), txn.amount, ledger_row=txn)
            for txn in sorted(supplied_rows, key=lambda txn: txn.dt)
        )
        account_waiting = [
            bank_transaction(account, external_id, TODAY - timedelta(days=days_ago), description, amount)
            for item_key, days_ago, description, amount in BANK_ITEMS_AWAITING_REVIEW
            if item_key == key
        ]
        waiting.extend(account_waiting)

        # The bank has already booked what waits for review, so its balance runs ahead of the
        # ledger's by exactly those items. Earlier foreign-currency rows count at their booked rate
        ledger_balance = sum(txn.amount if txn.fx_rate is None else round(txn.amount * float(txn.fx_rate)) for txn in account_rows)
        balance = ledger_balance + sum(item.observed_amount for item in account_waiting)
        db.add(
            BankExternalAccount(
                owner_id=demo.id,
                connection_id=connection.id,
                external_id=external_id,
                name=bank_account_name,
                institution_key=BANK_INSTITUTION_KEY,
                institution_name=BANK_INSTITUTION_NAME,
                login_key=BANK_LOGIN_KEY,
                currency=account.currency,
                # A card's available balance is the credit left, and a deposit account's is its balance
                balance=balance,
                available_balance=balance + (account.credit_limit or 0),
                balance_at=BANK_LAST_SYNC,
                last_seen_at=BANK_LAST_SYNC,
            )
        )
        db.add(
            BankAccountLink(
                owner_id=demo.id,
                account_id=account.id,
                connection_id=connection.id,
                provider=BANK_PROVIDER,
                external_account_id=external_id,
                external_account_name=bank_account_name,
                institution_name=BANK_INSTITUTION_NAME,
                import_kind=BankImportKind.INITIAL,
                import_start=BANK_IMPORT_START,
                linked_at=BANK_LINKED_AT,
                checkpoint=TODAY,
                importing=False,
                last_success_at=BANK_LAST_SYNC,
                last_attempt_at=BANK_LAST_SYNC,
                next_attempt_at=BANK_NEXT_SYNC,
            )
        )

    db.add_all(approved)
    db.add_all(waiting)
    db.add_all(
        BankPendingTransaction(
            owner_id=demo.id,
            account_id=accounts[key].id,
            transaction_date=TODAY,
            amount=amount,
            description=description,
            observed_at=BANK_LAST_SYNC,
        )
        for key, description, amount in BANK_PENDING_ITEMS
    )
    await db.flush()
    return len(approved), len(waiting)


async def _seed_budgets(db, users, categories):
    """Create recurring and one-off budgets with instances covering the window

    Recurring budgets are backdated to the window start so their history spans
    the whole generated series, and each period instance carries the creation
    time its period began
    """
    demo = users["demo"]
    system = categories["system"]
    window_created_at = datetime.combine(WINDOW_START, datetime.min.time(), tzinfo=UTC)

    groceries = BaseBudget(
        owner_id=demo.id,
        name="Monthly Groceries",
        currency="CAD",
        recurrence_freq=RecurrenceFreq.MONTHLY,
        instance_length=1,
        recurrence_dom=1,
        recurs=True,
        created_at=window_created_at,
    )
    getaway = BaseBudget(
        owner_id=demo.id,
        name="Weekend Getaway",
        currency="CAD",
        recurrence_freq=RecurrenceFreq.MONTHLY,
        instance_length=1,
        recurrence_dom=1,
        recurs=False,
        created_at=datetime.combine(TODAY.replace(day=1), datetime.min.time(), tzinfo=UTC),
    )
    utilities = BaseBudget(
        owner_id=demo.id,
        name="Utilities",
        currency="CAD",
        recurrence_freq=RecurrenceFreq.MONTHLY,
        instance_length=1,
        recurrence_dom=1,
        recurs=True,
        created_at=window_created_at,
    )

    # Ran continuously, was archived for two months, then reactivated this
    # month, purely so the history chart has a real ARCHIVED gap to render
    fitness = BaseBudget(
        owner_id=demo.id,
        name="Fitness",
        currency="CAD",
        recurrence_freq=RecurrenceFreq.MONTHLY,
        instance_length=1,
        recurrence_dom=1,
        recurs=True,
        created_at=window_created_at,
    )
    db.add_all([groceries, getaway, utilities, fitness])
    await db.flush()

    # The internet category was tracked for a while and later removed, leaving
    # the history reconstruction path with real data to work against
    db.add_all(
        [
            BudgetTrackedCategory(base_budget_id=groceries.id, category_id=system["Groceries"].id, added_at=WINDOW_START),
            BudgetTrackedCategory(base_budget_id=getaway.id, category_id=system["Travel"].id, added_at=TODAY.replace(day=1)),
            BudgetTrackedCategory(base_budget_id=utilities.id, category_id=system["Electricity"].id, added_at=WINDOW_START),
            BudgetTrackedCategory(base_budget_id=utilities.id, category_id=system["Water"].id, added_at=WINDOW_START),
            BudgetTrackedCategory(
                base_budget_id=utilities.id, category_id=system["Internet"].id, added_at=WINDOW_START, removed_at=_add_months(WINDOW_START, 9)
            ),
            BudgetTrackedCategory(base_budget_id=fitness.id, category_id=system["Health"].id, added_at=WINDOW_START),
        ]
    )

    def instance(base_budget, period_start, period_end, overall_limit):
        return Budget(
            base_budget_id=base_budget.id,
            period_start=period_start,
            period_end=period_end,
            overall_limit=overall_limit,
            created_at=datetime.combine(period_start, datetime.min.time(), tzinfo=UTC),
        )

    instances = []
    for month_start in _month_starts():
        period_end = compute_period_end(month_start, RecurrenceFreq.MONTHLY, 1, dom=1)
        instances.append(instance(groceries, month_start, period_end, 60_000))
        instances.append(instance(utilities, month_start, period_end, 25_000))

    current_month = TODAY.replace(day=1)
    instances.append(
        instance(
            getaway,
            current_month,
            compute_period_end(current_month, RecurrenceFreq.MONTHLY, 1, dom=1),
            40_000,
        )
    )

    # Fitness had contiguous monthly instances, then sat archived (no instance
    # generated) for the two months right before this one, then was reactivated
    # this month, leaving a two-month gap in its period history for the ARCHIVED
    # band to render around
    archived_months = (_add_months(current_month, -2), _add_months(current_month, -1))
    for month_start in _month_starts():
        if month_start in archived_months or month_start == current_month:
            continue
        gap_period_end = compute_period_end(month_start, RecurrenceFreq.MONTHLY, 1, dom=1)
        instances.append(instance(fitness, month_start, gap_period_end, 6_000))

    current_month_end = compute_period_end(current_month, RecurrenceFreq.MONTHLY, 1, dom=1)
    instances.append(instance(fitness, current_month, current_month_end, 6_000))

    db.add_all(instances)
    await db.flush()
    return len(instances)


async def _seed_preferences(db, users, accounts):
    """Create runway account picks and saved insights ranges"""
    db.add_all(
        [
            UserRunwayAccount(user_id=users["demo"].id, account_id=accounts["demo_chequing"].id),
            UserRunwayAccount(user_id=users["demo"].id, account_id=accounts["demo_savings"].id),
            SavedInsightsRange(user_id=users["demo"].id, name="Past 3 months", amount=3, unit="month", qualifier="past"),
            SavedInsightsRange(user_id=users["demo"].id, name="This year", amount=1, unit="year", qualifier="this"),
        ]
    )
    await db.flush()


def _apply_contribution_accruals(tax_advantaged, contributions):
    """Top up stored accruals so they match the generated contribution transfers"""
    for key in ("tfsa", "rrsp", "fhsa"):
        for year, amount in contributions[key].items():
            tax_advantaged["limits"][(key, year)].accrued_contributions = amount
            tax_advantaged[key].accrued_contributions += amount


async def seed_dev_data() -> None:
    """Replace the demo user's data with a freshly generated trailing window"""
    print(f"Seeding demo data for {WINDOW_START} through {TODAY}...")
    session_factory = create_migration_sessionmaker()
    async with session_factory() as db:
        await _delete_demo_data(db)
        system_categories = await _load_reference_data(db)

        institutions = await _seed_institutions(db)
        users = await _seed_users(db)
        categories = await _seed_categories(db, users, system_categories)
        merchants = await _seed_merchants(db, users, categories)
        tags = await _seed_tags(db, users)
        tax_advantaged = await _seed_tax_advantaged_categories(db, users)
        accounts = await _seed_accounts(db, users, institutions, tax_advantaged)

        contributions = {"tfsa": defaultdict(int), "rrsp": defaultdict(int), "fhsa": defaultdict(int)}
        txns = _starting_balance_transactions(users, accounts, system_categories, merchants)
        txns_built, tag_pairs, refund_pairs = _demo_transactions(
            users,
            accounts,
            categories,
            merchants,
            tags,
            contributions,
        )
        txns.extend(txns_built)

        txns.extend(_investment_activity(users, accounts, categories, merchants, txns))
        txns.extend(_archive_old_savings(users, accounts, categories, merchants, txns))
        txns.extend(_credit_card_payments(users, accounts, categories, merchants, txns))
        db.add_all(txns)
        await db.flush()

        db.add_all(TransactionTag(transaction_id=txn.id, tag_id=tag_id) for txn, tag_id in tag_pairs)

        db.add_all(TransactionLink(refund_transaction_id=refund.id, original_transaction_id=original.id) for refund, original in refund_pairs)

        snapshots = _balance_snapshots(accounts, txns)
        db.add_all(snapshots)

        approved_count, waiting_count = await _seed_bank_sync(db, users, accounts, merchants, txns)

        _apply_contribution_accruals(tax_advantaged, contributions)
        instance_count = await _seed_budgets(db, users, categories)
        await _seed_preferences(db, users, accounts)

        await db.commit()

    print(f"  Accounts: {len(accounts)}")
    print(f"  Transactions: {len(txns)}, Snapshots: {len(snapshots)}")
    print(f"  Bank transactions: {approved_count} approved, {waiting_count} waiting for review")
    print(f"  Budget instances: {instance_count}")
    print(f"Seed complete, log in as {DEMO_USER_EMAIL} with password {PASSWORD}")


if __name__ == "__main__":
    # Every model must be mapped before the first flush, since a foreign key into a model
    # this script never imports, such as the import run a transaction can belong to, fails
    # to resolve otherwise
    import_all_models()
    asyncio.run(seed_dev_data())
