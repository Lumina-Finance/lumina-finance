"""Transaction import account mapping"""

import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.base import PermissionLevel
from app.models.user import User
from app.permissions import check_account_access
from app.permissions.accounts import AccountAccessLookup, load_account_access_lookup
from app.schemas.import_run import TransactionImportAccountMapping
from app.services.allowance.currency import require_currency
from app.services.allowance.require import require_allowance
from app.services.importers.shared.account_creation_helpers import (
    create_import_account,
    load_import_account_references,
    validate_import_account_currency,
)
from app.services.importers.shared.stats import ImportStats
from app.services.importers.shared.validation_helpers import strip_import_text_or_raise
from app.services.transactions.accounts import require_writable_account
from app.services.transactions.validation import ADJUSTMENT_ONLY_ACCOUNT_TYPES


@dataclass
class ImportAccountSources:
    """Store what every declared account source resolves to

    Attributes:
        accounts_by_source: Account rows keyed by trimmed account source
        outside_sources: Trimmed sources answered as money outside the tracked accounts
    """

    accounts_by_source: dict[str, Account]
    outside_sources: set[str]


async def resolve_import_account_sources(
    db: AsyncSession,
    user: User,
    mappings: list[TransactionImportAccountMapping],
    stats: ImportStats,
    counterparty_only_sources: set[str],
) -> ImportAccountSources:
    """Resolve every declared account source to an account or to the outside answer

    A source rows are written to is checked for write access to an open, unarchived account, while a
    source only ever used as a transfer's counterparty needs read access alone, and create mappings
    insert a new personal account and opening balance snapshot

    Args:
        db: Active database session
        user: Authenticated user running the import
        mappings: Account source mappings from the import payload
        stats: Import summary counters updated while accounts are matched or created
        counterparty_only_sources: Trimmed sources no row is written to, which the caller works out
            from its own rows rather than taking from the payload, since resolving one of these
            asks less of the account than writing to it does

    Returns:
        Accounts keyed by source, and the sources answered as outside the tracked accounts

    Raises:
        HTTPException: Raised with 422 when a source is declared twice or maps to no single answer
    """
    # The file's own mistakes come first, so the user is told to fix them rather than refused
    _check_account_mappings(mappings)

    accounts_by_source: dict[str, Account] = {}
    outside_sources: set[str] = set()

    # Acquire fresh caller-bound facts without changing the order of account policy decisions
    access_lookup = await load_account_access_lookup(
        db, {mapping.account_id for mapping in mappings if mapping.account_id is not None}, user.id
    )
    existing_currencies, existing_institutions = await load_import_account_references(
        db,
        {mapping.create.currency.upper() for mapping in mappings if mapping.create is not None},
        {mapping.create.institution_id for mapping in mappings if mapping.create is not None and mapping.create.institution_id is not None},
    )

    # Asked once for every account the import creates, and once for each currency among them, before
    # any is written, so a refusal saves nothing
    creating = sum(1 for mapping in mappings if mapping.create is not None and not mapping.outside)
    if creating:
        for currency in sorted({mapping.create.currency.upper() for mapping in mappings if mapping.create is not None and not mapping.outside}):
            await validate_import_account_currency(db, currency, existing_currencies=existing_currencies)
            await require_currency(user.id, user.base_currency, currency)
        await require_allowance(db, user.id, AllowanceKind.ACCOUNT, adding=creating)

    # Build each declared account source once so import rows can use a stable lookup map
    for mapping in mappings:
        source = strip_import_text_or_raise(mapping.source, "Account source")
        if mapping.outside:
            outside_sources.add(source)
            continue

        accounts_by_source[source] = await _get_or_create_import_account_for_mapping(
            db,
            user,
            mapping,
            source,
            stats,
            is_counterparty_only=source in counterparty_only_sources,
            access_lookup=access_lookup,
            existing_currencies=existing_currencies,
            existing_institutions=existing_institutions,
        )
    return ImportAccountSources(accounts_by_source=accounts_by_source, outside_sources=outside_sources)


def _check_account_mappings(mappings: list[TransactionImportAccountMapping]) -> None:
    """Refuse a source listed twice or a mapping that doesn't name exactly one account action, before any account is read or written

    Raises:
        HTTPException: Raised with 422 for the first mapping at fault
    """
    sources: set[str] = set()
    for mapping in mappings:
        source = strip_import_text_or_raise(mapping.source, "Account source")
        if source in sources:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"The account source {source} is listed more than once"
            )
        sources.add(source)

        actions = (mapping.account_id is not None) + (mapping.create is not None)
        if actions != (0 if mapping.outside else 1):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The account source {source} must map to exactly one account action",
            )


async def _get_or_create_import_account_for_mapping(
    db: AsyncSession,
    user: User,
    mapping: TransactionImportAccountMapping,
    source: str,
    stats: ImportStats,
    is_counterparty_only: bool,
    access_lookup: AccountAccessLookup,
    existing_currencies: set[str],
    existing_institutions: set[uuid.UUID],
) -> Account:
    """Return the account selected by one import account source mapping

    Args:
        db: Active database session
        user: Authenticated user running the import
        mapping: Account source mapping from the import payload
        source: Trimmed account source used in validation messages
        stats: Import summary counters updated when an account is reused or created
        is_counterparty_only: True when no row is written to this source, which resolves it under
            the weaker rule a transfer's counterparty needs
        access_lookup: Fresh caller-bound access facts for every declared account ID
        existing_currencies: Currency facts for this resolver invocation
        existing_institutions: Institution facts for this resolver invocation

    Returns:
        Existing or newly created account row for the import source

    Raises:
        HTTPException: Raised with 404 or 422 when the existing account can't be used
    """
    if mapping.account_id is not None:
        account = (
            await _get_counterparty_import_account(db, user, mapping.account_id, access_lookup)
            if is_counterparty_only
            else await get_existing_import_account(db, user, mapping.account_id, access_lookup)
        )
        stats.reused_account_ids.add(account.id)
        return account

    account = await create_import_account(
        db, user, mapping.create, existing_currencies=existing_currencies, existing_institutions=existing_institutions
    )
    stats.accounts_created += 1
    stats.created_account_ids.append(account.id)
    return account


async def get_existing_import_account(
    db: AsyncSession,
    user: User,
    account_id: uuid.UUID,
    access_lookup: AccountAccessLookup,
) -> Account:
    """Return an existing account after validating import write access

    Args:
        db: Active database session
        user: Authenticated user running the import
        account_id: Existing account ID selected for an import source
        access_lookup: Fresh caller-bound access facts for this resolver invocation

    Returns:
        Writable, non-archived account row

    Raises:
        HTTPException: Raised with 422 when the account is archived or is a property or vehicle, and
            403 with the check's sentence when its currency keeps it read-only
    """
    account = await check_account_access(
        db,
        account_id,
        user.id,
        PermissionLevel.WRITE,
        access_lookup=access_lookup,
    )
    await require_writable_account(db, user, account)
    if account.account_type in ADJUSTMENT_ONLY_ACCOUNT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Imports can't add transactions to property or vehicle accounts",
        )
    return account


async def _get_counterparty_import_account(
    db: AsyncSession,
    user: User,
    account_id: uuid.UUID,
    access_lookup: AccountAccessLookup,
) -> Account:
    """Return an existing account that only ever appears as a transfer's counterparty

    Read access is enough, and the account may be archived, because no row is written to
    it: the transfer records where its money came from or went to. This is the rule a transfer
    entered by hand already resolves its counterparty under, and the whole reason for it is that
    archiving happens after the money moved

    Args:
        db: Active database session
        user: Authenticated user running the import
        account_id: Existing account ID selected for a counterparty-only import source
        access_lookup: Fresh caller-bound access facts for this resolver invocation

    Returns:
        Readable account row for the import source

    Raises:
        HTTPException: Raised with 404 when the account does not exist, or when the user holds no
            read access to it, which is reported the same way rather than as a refusal
    """
    return await check_account_access(db, account_id, user.id, PermissionLevel.READ, access_lookup=access_lookup)
