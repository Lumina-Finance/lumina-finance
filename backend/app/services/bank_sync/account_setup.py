"""Setting up many accounts from one connection's bank accounts in a single save

The table lists every bank account on a connection that no account follows yet. The user links each one
to an account they have, creates an account for it, or leaves it out, and picks one day the imports
start on. Nothing is stored for a bank account left out, so the table can be opened again at any time
with whatever is still left.

An account with transactions on or after that day doesn't follow it. Its import starts the day after its
latest transaction, so the bank sends none of the days it already covers. An import can't start after
today, so an account with a transaction today starts today. An account whose latest transaction is before
the chosen day starts on that day, as the user chose, and the table warns when that leaves days neither
covers.

A created account takes the bank account's currency. One of a type bank sync takes is linked. One of any
other type is created without a link, starting from the balance the bank last gave, and the bank
account keeps which account that was, so it is never offered again while the account exists.

The save is all or nothing, so a refusal names the bank account it is about and leaves nothing behind.
It takes the locks linking one account takes, in the same order: the accounts, the connection, the bank
accounts, then the links. Links are written in the bank accounts' order, so two saves naming the same bank
accounts queue rather than deadlock. An account's ended links are read without a lock, since a review
decision locks an account's links before the account
"""

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, date, datetime

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.bank_connection import (
    BankAccountLink,
    BankConnection,
    BankExternalAccount,
    BankImportKind,
    BankLinkState,
    UnavailableReason,
)
from app.models.base import ACCOUNT_KIND_BY_TYPE, AccountKind, AccountType
from app.models.currency import Currency
from app.models.transaction import Transaction
from app.models.user import User
from app.schemas.account import CreateAccountRequest
from app.schemas.bank_sync import (
    AccountSetupResponse,
    BankConnectionResponse,
    NewAccountFromBank,
    SetUpAccountsRequest,
    SetUpBankAccountResponse,
)
from app.services.accounts.access import check_own_personal_accounts
from app.services.accounts.creation import AccountCreationScope, create_account_with_initial_balance_history
from app.services.allowance.currency import find_foreign_currencies_reason, is_other_currency, require_currency, require_writable_record
from app.services.allowance.require import require_allowance
from app.services.bank_sync.availability import (
    LINK_NOT_OWN_DETAIL,
    LINKABLE_ACCOUNT_TYPES,
    Unavailability,
    find_unavailability,
    get_institution_allowance,
    list_eligible_account_ids,
    list_writable_link_candidates,
    read_linked_bank_accounts,
    require_bank_linking,
)
from app.services.bank_sync.connections import (
    build_connection_responses,
    get_own_connection,
    read_discovering_connections,
    read_listed_bank_accounts,
)
from app.services.bank_sync.import_range import calculate_import_range, check_import_days, later_transaction
from app.services.bank_sync.links import get_working_connection, point_link_at, queue_first_import, request_fresh_discovery
from app.services.bank_sync.providers.contract import is_iso_currency_code
from app.services.cache_state.updates import mark_user_cache_changed, mark_user_status_changed
from app.services.transactions.validation import ADJUSTMENT_ONLY_ACCOUNT_TYPES
from app.utils.dates import resolve_timezone

# Another link took one of the bank accounts while this save ran, and which one isn't known
BANK_ACCOUNT_TAKEN = "One of these bank accounts was just linked to another account. Please check the list and try again"


async def describe_account_setup(db: AsyncSession, user: User, connection_id: uuid.UUID) -> AccountSetupResponse:
    """Return a connection's bank accounts that no account follows yet, asking for a fresh discovery when due

    Args:
        db: Active database session
        user: The connection's owner
        connection_id: The connection to set accounts up from

    Returns:
        The bank accounts with the accounts each could be linked to, and the days an import may start on

    Raises:
        HTTPException 403: The user may not link bank accounts
        HTTPException 404: The connection isn't the user's
        HTTPException 409: The provider rejected the connection
        HTTPException 422: The deployment doesn't enable the provider, or the profile's timezone no longer resolves
    """
    await require_bank_linking(db, user.id)
    connection, adapter = await get_working_connection(db, user.id, connection_id, lock=False)
    today = datetime.now(resolve_timezone(user.tz)).date()
    if await request_fresh_discovery(db, connection, now=datetime.now(UTC)):
        # The connection now shows a listing pending. That changes none of the user's data
        await mark_user_status_changed(db, user.id)
        await db.commit()

    taken = {*await read_linked_bank_accounts(db, user.id), *await _read_set_up_bank_accounts(db, user.id)}
    allowance = await get_institution_allowance(db, user.id, connection.provider)
    candidates = await list_writable_link_candidates(db, user)
    listed = [
        bank_account
        for bank_account in (await read_listed_bank_accounts(db, [connection.id]))[connection.id]
        if (connection.provider, bank_account.external_id) not in taken
    ]
    create_refusals = await _find_create_refusals(db, user, {bank_account.currency for bank_account in listed})
    bank_accounts = [
        SetUpBankAccountResponse(
            external_id=bank_account.external_id,
            name=bank_account.name,
            institution_name=bank_account.institution_name,
            currency=bank_account.currency,
            custom_currency=not is_iso_currency_code(bank_account.currency),
            balance=bank_account.balance,
            create_refusal=create_refusals.get(bank_account.currency),
            eligible_account_ids=list_eligible_account_ids(
                bank_account, candidates, linked_to=None, allowance=allowance, provider_name=adapter.provider_name
            ),
        )
        for bank_account in listed
    ]
    eligible = {account_id for bank_account in bank_accounts for account_id in bank_account.eligible_account_ids}
    import_range = calculate_import_range(today=today, latest_ledger_date=None, history_months=adapter.history_limit_months)
    return AccountSetupResponse(
        bank_accounts=bank_accounts,
        earliest_start_date=import_range.earliest_allowed,
        latest_start_date=import_range.latest_allowed,
        latest_transaction_dates=await _read_latest_transaction_dates(db, eligible, today=today),
        accounts_with_later_transactions=await _read_accounts_with_later_transactions(db, eligible, today=today),
        discovery_pending=connection.id in await read_discovering_connections(db, [connection.id]),
        discovered=connection.discovered_at is not None,
    )


async def set_up_accounts(db: AsyncSession, user: User, connection_id: uuid.UUID, request: SetUpAccountsRequest) -> BankConnectionResponse:
    """Link and create the accounts the user chose for a connection's bank accounts, in one save

    Args:
        db: Active database session
        user: The connection's owner
        connection_id: The connection listing the bank accounts
        request: What to do with each bank account, and the day the imports start on for every account
            without transactions on or after it

    Returns:
        The connection, with the bank accounts now linked or set up

    Raises:
        HTTPException 403: The user may not link bank accounts or add the accounts, or an account
            isn't their own personal account
        HTTPException 404: The connection or an account isn't the user's, or the connection no
            longer lists a bank account
        HTTPException 409: An account or a bank account is already linked or set up, or the provider
            rejected the connection
        HTTPException 422: An account is archived or of a type bank sync doesn't take, a currency
            doesn't fit, an institution would go over the user's limit, or the start is outside the
            import range
    """
    await require_bank_linking(db, user.id)
    connection = await get_own_connection(db, user.id, connection_id)
    rows = sorted(request.accounts, key=lambda row: row.external_account_id)
    external_ids = [row.external_account_id for row in rows]
    account_ids = [row.account_id for row in rows if row.account_id is not None]

    # Asked before any row is locked, since a file import takes the account allowance's lock before
    # it locks accounts, and asked once for all of them, so a refusal is about the whole save
    creating = [row.external_account_id for row in rows if row.create is not None]
    await _require_new_accounts(db, user, connection, creating)

    accounts = await _lock_accounts(db, user, account_ids)
    connection, adapter = await get_working_connection(db, user.id, connection_id, lock=True)
    bank_accounts = await _lock_bank_accounts(db, user, connection, external_ids, provider_name=adapter.provider_name)
    linked_before = await _read_linked_before(db, accounts)

    today = datetime.now(resolve_timezone(user.tz)).date()
    import_range = calculate_import_range(today=today, latest_ledger_date=None, history_months=adapter.history_limit_months)
    check_import_days(import_range, request.start_date, today)
    latest_dates = await _read_latest_transaction_dates(db, accounts, today=today)

    linked_to = await read_linked_bank_accounts(db, user.id)
    allowance = await get_institution_allowance(db, user.id, connection.provider)
    links = []
    for row in rows:
        bank_account = bank_accounts[row.external_account_id]
        linked = linked_to.get((connection.provider, bank_account.external_id))
        if linked is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"{bank_account.name} is already linked to {linked[1]}")
        if row.create is not None:
            account = await _create_account(db, user, bank_account, row.create)
            if account.account_type not in LINKABLE_ACCOUNT_TYPES:
                bank_account.set_up_account_id = account.id
                continue
        else:
            account = accounts[row.account_id]

        unavailable = find_unavailability(bank_account, account, linked_to=None, allowance=allowance, provider_name=adapter.provider_name)
        if unavailable is not None:
            raise _refuse_unavailable(unavailable, bank_account, account)

        # The rows after this one count its institution as in use
        allowance = replace(allowance, in_use={**allowance.in_use, bank_account.institution_key: bank_account.institution_name})
        link = BankAccountLink(
            owner_id=user.id,
            account_id=account.id,
            import_kind=BankImportKind.RELINK if account.id in linked_before else BankImportKind.INITIAL,
        )
        account_range = calculate_import_range(
            today=today, latest_ledger_date=latest_dates.get(account.id), history_months=adapter.history_limit_months
        )
        point_link_at(link, connection, bank_account, import_start=account_range.start_from(request.start_date))
        links.append(link)

    # A bank account can be reached through another connection, whose link isn't held off by the
    # locks here. The one-ledger-per-bank-account index refuses whichever link is written second
    db.add_all(links)
    try:
        await db.flush()
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=BANK_ACCOUNT_TAKEN) from error

    if links:
        await queue_first_import(db, connection)
    await mark_user_cache_changed(db, user.id)
    await db.commit()
    return (await build_connection_responses(db, user, [connection]))[0]


async def _require_new_accounts(db: AsyncSession, user: User, connection: BankConnection, external_ids: Collection[str]) -> None:
    """Refuse the accounts about to be created when the app doesn't hold a currency or the allowance check refuses them

    Raises:
        HTTPException 403: The installed allowance check refused, with its reason as the detail
        HTTPException 422: A bank account's currency isn't one an account can be in
    """
    if not external_ids:
        return
    named = await db.execute(
        select(BankExternalAccount.name, BankExternalAccount.currency, Currency.id)
        .outerjoin(Currency, Currency.id == BankExternalAccount.currency)
        .where(BankExternalAccount.connection_id == connection.id, BankExternalAccount.external_id.in_(external_ids))
        .order_by(BankExternalAccount.external_id)
    )
    currencies = set()
    for name, currency, held in named:
        if held is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"{name} is in a currency no account can be in")
        currencies.add(currency)
    for currency in sorted(currencies):
        await require_currency(user.id, user.base_currency, currency)
    await require_allowance(db, user.id, AllowanceKind.ACCOUNT, adding=len(external_ids))


async def _lock_accounts(db: AsyncSession, user: User, account_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Account]:
    """Lock the accounts to link in id order and return them by id, refusing one that can't take a link

    Locked, an archive or another link of the same account waits for this save and sees what it did

    Raises:
        HTTPException 403: An account isn't the user's own personal account, or is read-only
        HTTPException 404: An account isn't visible to the user
        HTTPException 422: An account is archived
    """
    if not account_ids:
        return {}
    await check_own_personal_accounts(db, account_ids, user.id, not_own_detail=LINK_NOT_OWN_DETAIL)
    locked = await db.scalars(
        select(Account)
        .where(Account.id.in_(account_ids))
        .order_by(Account.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    accounts = {account.id: account for account in locked}
    if len(accounts) < len(account_ids):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")
    for account in accounts.values():
        await require_writable_record(db, user, account)
        if account.is_archived:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"{account.name} is archived, so it can't be linked to a bank"
            )
    return accounts


async def _lock_bank_accounts(
    db: AsyncSession, user: User, connection: BankConnection, external_ids: Collection[str], *, provider_name: str
) -> dict[str, BankExternalAccount]:
    """Lock the listed bank accounts in external id order and return them by external id, refusing one already set up

    Locked for update, so the same save sent twice queues behind the first and finds what it set up

    Raises:
        HTTPException 404: The connection no longer lists one of them
        HTTPException 409: An account was already made from one of them, through this connection or another
    """
    locked = await db.scalars(
        select(BankExternalAccount)
        .where(
            BankExternalAccount.connection_id == connection.id,
            BankExternalAccount.external_id.in_(external_ids),
            BankExternalAccount.listed.is_(True),
        )
        # The order a listing writes them in, whatever the database's own collation, so the two never deadlock
        .order_by(BankExternalAccount.external_id.collate("C"))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    bank_accounts = {bank_account.external_id: bank_account for bank_account in locked}
    if len(bank_accounts) < len(external_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{provider_name} no longer returns one of these bank accounts. Please check the list and try again",
        )
    set_up = await _read_set_up_bank_accounts(db, user.id)
    for bank_account in bank_accounts.values():
        name = set_up.get((connection.provider, bank_account.external_id))
        if name is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"{bank_account.name} is already set up as {name}")
    return bank_accounts


async def _read_set_up_bank_accounts(db: AsyncSession, user_id: uuid.UUID) -> dict[tuple[str, str], str]:
    """Return the name of the account made from each bank account that has no link, by provider and external id

    Two connections can list the same bank account, so one made through either counts
    """
    made = await db.execute(
        select(BankConnection.provider, BankExternalAccount.external_id, Account.name)
        .join(BankConnection, BankConnection.id == BankExternalAccount.connection_id)
        .join(Account, Account.id == BankExternalAccount.set_up_account_id)
        .where(BankExternalAccount.owner_id == user_id)
    )
    return {(provider, external_id): name for provider, external_id, name in made}


async def _find_create_refusals(db: AsyncSession, user: User, currencies: Collection[str]) -> dict[str, str]:
    """Return why no account can be made in a bank account's currency, by currency, leaving out the ones that can

    A currency of the provider's own is left out too, since its bank account already says so
    """
    asked = {currency for currency in currencies if is_iso_currency_code(currency)}
    held = set(await db.scalars(select(Currency.id).where(Currency.id.in_(asked))))
    refusals = {currency: f"No account can be in {currency}." for currency in asked - held}
    others = {currency for currency in held if is_other_currency(user.base_currency, currency, None)}
    reason = await find_foreign_currencies_reason(user.id) if others else None
    return refusals | ({currency: reason for currency in others} if reason is not None else {})


async def _read_linked_before(db: AsyncSession, accounts: Mapping[uuid.UUID, Account]) -> set[uuid.UUID]:
    """Return which accounts had a link that has ended, refusing one that still has a link

    An account waiting for its bank account to be chosen again is refused too, since that is answered
    in its own link flow, which clears what the old bank account left

    Raises:
        HTTPException 409: An account is linked, or waits for its bank account to be chosen again
    """
    if not accounts:
        return set()
    links = await db.execute(select(BankAccountLink.account_id, BankAccountLink.state).where(BankAccountLink.account_id.in_(accounts)))
    linked_before = set()
    for account_id, state in links:
        name = accounts[account_id].name
        if state == BankLinkState.ACTIVE:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"{name} is already linked to a bank")
        if state == BankLinkState.CHOOSE_ACCOUNT:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=f"{name} needs its bank account chosen again. Please do that on its own page"
            )
        linked_before.add(account_id)
    return linked_before


async def _create_account(db: AsyncSession, user: User, bank_account: BankExternalAccount, new: NewAccountFromBank) -> Account:
    """Create the account the user asked for in the bank account's currency, without committing

    One that will be linked starts from zero, since its history comes from the bank. Any other starts from
    the bank's balance, when the bank gave one
    """
    linked = new.account_type in LINKABLE_ACCOUNT_TYPES
    return await create_account_with_initial_balance_history(
        db,
        CreateAccountRequest(
            account_kind=ACCOUNT_KIND_BY_TYPE[new.account_type],
            account_type=new.account_type,
            name=new.name,
            currency=bank_account.currency,
            starting_balance=None if linked else _read_starting_balance(bank_account.balance, new.account_type),
        ),
        AccountCreationScope(owner_id=user.id, group_id=None, anchor_tz=user.tz),
        user,
    )


def _read_starting_balance(balance: int | None, account_type: AccountType) -> int | None:
    """Return the bank's balance as the ledger keeps it, or None when the bank gave none

    Banks differ on the sign of a debt, so either one is saved as owed. A property or vehicle can't be worth
    less than zero, so one reported below it starts from zero rather than refusing the whole save
    """
    if balance is None:
        return None
    if ACCOUNT_KIND_BY_TYPE[account_type] != AccountKind.ASSET:
        return -abs(balance)
    return max(balance, 0) if account_type in ADJUSTMENT_ONLY_ACCOUNT_TYPES else balance


async def _read_latest_transaction_dates(db: AsyncSession, account_ids: Collection[uuid.UUID], *, today: date) -> dict[uuid.UUID, date]:
    """Return the date of each account's latest transaction dated today or earlier, leaving out an account with none"""
    if not account_ids:
        return {}
    latest = await db.execute(
        select(Transaction.account_id, func.max(Transaction.dt))
        .where(Transaction.account_id.in_(account_ids), Transaction.dt <= today)
        .group_by(Transaction.account_id)
    )
    return dict(latest.all())


async def _read_accounts_with_later_transactions(db: AsyncSession, account_ids: Collection[uuid.UUID], *, today: date) -> list[uuid.UUID]:
    """Return the accounts holding a transaction of the user's own dated after today"""
    if not account_ids:
        return []
    return list(
        await db.scalars(select(Transaction.account_id).where(Transaction.account_id.in_(account_ids), later_transaction(today)).distinct())
    )


def _refuse_unavailable(unavailable: Unavailability, bank_account: BankExternalAccount, account: Account) -> HTTPException:
    """Return the refusal for a bank account the eligibility check found unavailable, naming it since one save covers many"""
    status_code = status.HTTP_422_UNPROCESSABLE_CONTENT
    match unavailable.reason:
        case UnavailableReason.CURRENCY_MISMATCH:
            detail = f"{bank_account.name} is in {bank_account.currency}, but {account.name} is in {account.currency}"
        case UnavailableReason.CUSTOM_CURRENCY:
            detail = f"{bank_account.name} uses a currency of its own, so no link is possible"
        case UnavailableReason.INSTITUTION_LIMIT:
            status_code = status.HTTP_403_FORBIDDEN
            detail = f"Linking {bank_account.name} {unavailable.message[0].lower()}{unavailable.message[1:]}"
        case UnavailableReason.ACCOUNT_TYPE:
            detail = f"{account.name} is of a type that can't be linked to a bank yet"
        case UnavailableReason.ALREADY_LINKED:
            status_code = status.HTTP_409_CONFLICT
            detail = f"{bank_account.name} is already linked to another account"
    return HTTPException(status_code=status_code, detail=detail)
