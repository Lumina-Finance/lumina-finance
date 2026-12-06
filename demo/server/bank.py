"""Makes every bank provider the demo offers answer with made-up accounts and transactions

Each installed provider keeps its name, its form and its limits, so connecting looks as it does on a
real install, but whatever the visitor types in is accepted, and no request leaves the page. The
answers come from the credential alone, so the same connection lists the same accounts on every sync,
and a record keeps its id and amount however often a window asks for it. The connection the seed made
lists the accounts it linked, so syncing it brings in the day's new records

Providers that send the visitor to their bank to sign in are turned off by the server's settings,
since leaving the page would end the demo
"""

import hashlib
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.services.bank_sync import two_factor_requirement
from app.services.bank_sync.providers import registry
from app.services.bank_sync.providers.contract import ExternalAccount, FetchResult, ProviderRecord

# The credential the seed stored for its connection, and the accounts it linked under it, by id. Their
# balances are left out, since the seed's ledger decides them and a made-up one would disagree
_SEEDED_CREDENTIAL = "https://demo:demo@simplefin.invalid/simplefin"
_SEEDED_ACCOUNTS = {
    "ACT-8a41c06e5f7d2b93": ("Everyday Chequing (6412)", "CAD", None),
    "ACT-3c9e12f8a6b04d75": ("High-Interest Savings (0957)", "CAD", None),
    "ACT-e27b5a90c41d8f36": ("Platinum Rewards Visa (3308)", "CAD", None),
}
_SEEDED_INSTITUTION = ("maplewood-bank.example", "Maplewood Bank", "CON-5d1f0c7a2b9e4683")

# The accounts a new connection lists: a name, a currency and a starting balance in cents
_NEW_ACCOUNTS = (
    ("Everyday Chequing", "CAD", 315_240),
    ("Cash Back Mastercard", "CAD", -48_215),
)
_NEW_INSTITUTION = ("demobank.example", "Demo Bank")

# What the made-up records are, as a description and the range of their amounts in cents
_DESCRIPTIONS = (
    ("GREENLEAF GROCERS #2231", 2_500, 14_000),
    ("CORNER CAFE", 450, 1_600),
    ("CITY TRANSIT FARE", 325, 325),
    ("MAPLE HARDWARE", 1_200, 9_000),
    ("NORTHSIDE PHARMACY", 800, 4_500),
    ("FUEL STOP 118", 4_000, 8_500),
    ("STREAMORA SUBSCRIPTION", 1_649, 1_649),
)

# How far back a new connection's history reaches
_HISTORY_DAYS = 90


def _number(*parts: object) -> int:
    """A stable number made from the given parts, the same on every visit"""
    digest = hashlib.sha256("|".join(str(part) for part in parts).encode()).digest()
    return int.from_bytes(digest[:8], "big")


def _accounts_for(credential: str) -> list[tuple[str, str, str, int | None, tuple[str, str, str]]]:
    """The accounts a credential reaches, as id, name, currency, balance and institution"""
    if credential == _SEEDED_CREDENTIAL:
        return [(key, name, currency, balance, _SEEDED_INSTITUTION) for key, (name, currency, balance) in _SEEDED_ACCOUNTS.items()]
    login = f"CON-{_number('login', credential) % 16**12:012x}"
    return [
        (f"ACT-{_number('account', credential, index) % 16**16:016x}", name, currency, balance, (*_NEW_INSTITUTION, login))
        for index, (name, currency, balance) in enumerate(_NEW_ACCOUNTS)
    ]


def _records_for(account_id: str, credential: str, start: date, end: date, *, include_pending: bool) -> tuple[ProviderRecord, ...]:
    """The made-up records of one account dated from start up to end, one or none a day

    A new connection's history starts _HISTORY_DAYS before today. The seeded connection's history is in
    the database already, so it gets only today's records. Today's record is pending, and left out
    unless pending ones are asked for
    """
    today = datetime.now(UTC).date()
    first = today if credential == _SEEDED_CREDENTIAL else today - timedelta(days=_HISTORY_DAYS)
    last = today if include_pending else today - timedelta(days=1)
    records = []
    day = max(start, first)
    while day <= end and day <= last:
        number = _number("record", account_id, day.isoformat())
        if number % 3 != 0 or day == today:
            description, lowest, highest = _DESCRIPTIONS[number % len(_DESCRIPTIONS)]
            cents = lowest + (number // 7) % (highest - lowest + 1)
            records.append(
                ProviderRecord(
                    external_id=f"TRN-{account_id[-8:]}-{day:%Y%m%d}",
                    date=day,
                    amount=-cents,
                    raw_amount=f"-{cents // 100}.{cents % 100:02d}",
                    description=description,
                    note=None,
                    merchant=None,
                    pending=day == today,
                )
            )
        day += timedelta(days=1)
    return tuple(records)


def _fetch_result(credential: str, account_ids: Sequence[str] | None, start: date, end: date, *, include_pending: bool = False) -> FetchResult:
    """The accounts asked for, or all of them with no records, over the window from start up to end"""
    now = datetime.now(UTC)
    accounts = []
    for account_id, name, currency, balance, (institution_key, institution_name, login_key) in _accounts_for(credential):
        if account_ids is not None and account_id not in account_ids:
            continue
        records = _records_for(account_id, credential, start, end, include_pending=include_pending) if account_ids is not None else ()
        accounts.append(
            ExternalAccount(
                external_id=account_id,
                name=name,
                institution_key=institution_key,
                institution_name=institution_name,
                login_key=login_key,
                currency=currency,
                currency_raw=currency,
                balance=balance,
                available_balance=balance,
                balance_at=now,
                records=records,
            )
        )
    return FetchResult(accounts=tuple(accounts))


def _demo_adapter(adapter: type) -> type:
    """The provider's adapter with its settings kept and its every request answered here"""

    class DemoAdapter(adapter):
        @classmethod
        def on_startup(cls) -> None:
            return

        async def claim(self, supplied: Mapping[str, str]) -> str:
            return "|".join(f"{key}={value}" for key, value in sorted(supplied.items()))

        async def release_credential(self, credential: str) -> None:
            return

        def server_host(self, credential: str) -> str:
            return "demo.invalid"

        async def discover(self, credential: str, *, currency_exponents: Mapping[str, int]) -> FetchResult:
            today = datetime.now(UTC).date()
            return _fetch_result(credential, None, today, today)

        async def fetch(
            self,
            credential: str,
            *,
            account_ids: Sequence[str],
            start: datetime,
            end: datetime,
            include_pending: bool,
            timezone: ZoneInfo,
            currency_exponents: Mapping[str, int],
        ) -> FetchResult:
            # The window ends before its end instant, so its last day is the one just before it
            last_day = (end - timedelta(microseconds=1)).astimezone(timezone).date()
            return _fetch_result(credential, account_ids, start.astimezone(timezone).date(), last_day, include_pending=include_pending)

    DemoAdapter.__name__ = DemoAdapter.__qualname__ = f"Demo{adapter.__name__}"
    return DemoAdapter


async def _demo_meets_bank_sync_bar(*_args: object, **_kwargs: object) -> bool:
    """Lets the demo's visitor use bank sync without a second factor"""
    return True


def install() -> None:
    """Replace each installed provider's adapter with its demo version

    Bank sync here reaches only made-up banks, and the demo signs its visitor in with a password and no
    code, so the two-factor sign-in bank sync needs on a real install is treated as met
    """
    adapters = registry.load_adapters()
    for provider_id, adapter in list(adapters.items()):
        adapters[provider_id] = _demo_adapter(adapter)
    two_factor_requirement.meets_bank_sync_bar = _demo_meets_bank_sync_bar
