"""Staging steps every import run shares, whichever importer opened it"""

import uuid
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.imports import ABANDONED_RUN_AGE
from app.db.rls.functions import PRUNE_EXPIRED_IMPORT_RUNS
from app.models.base import PermissionLevel
from app.models.category import Category
from app.models.import_run import ImportRun, ImportRunSource, ImportStagedRow
from app.models.merchant import Merchant
from app.models.tag import Tag
from app.models.user import ImportRulesMode, User
from app.permissions import check_account_access
from app.permissions.accounts import AccountAccessLookup, load_account_access_lookup
from app.schemas.import_run import (
    MAX_IMPORT_MAPPINGS,
    CsvImportLayout,
    TransactionImportAccountMapping,
    TransactionImportCategoryMapping,
    TransactionImportMerchantMapping,
    TransactionImportTagMapping,
)
from app.services.allowance.require import require_import_rows
from app.services.importers.shared.account_creation_helpers import (
    load_import_account_references,
    parse_import_account_type,
    validate_import_account_currency,
    validate_import_account_institution,
)
from app.services.importers.shared.categories import (
    get_visible_import_category,
    load_visible_import_categories,
    parse_import_category_kind,
)
from app.services.importers.shared.merchants import (
    load_usable_import_merchants,
    require_usable_import_merchant,
)
from app.services.importers.shared.name_keys import load_import_name_keys
from app.services.importers.shared.run_locking import load_locked_run
from app.services.importers.shared.tags import load_usable_import_tags, require_usable_import_tag
from app.services.importers.shared.validation_helpers import strip_import_text_or_raise

# How a refusal names the importer a run belongs to
_RUN_SOURCE_LABELS = {
    ImportRunSource.GENERIC: "a CSV import",
    ImportRunSource.FIREFLY: "a Firefly III import",
    ImportRunSource.ACTUAL_BUDGET: "an Actual Budget import",
    ImportRunSource.OFX: "an OFX import",
    ImportRunSource.QIF: "a QIF import",
}


def describe_run_source(source: ImportRunSource) -> str:
    """Name the importer a run belongs to as a refusal says it, such as "a CSV import"

    Args:
        source: Importer that opened the run

    Returns:
        The name, led by its article
    """
    return _RUN_SOURCE_LABELS[source]


@dataclass
class StagingReferences:
    """Complete caller-local reference facts used only by one staging request"""

    account_access: AccountAccessLookup
    currencies: set[str]
    institutions: set[uuid.UUID]
    categories: dict[uuid.UUID, Category]
    merchants: dict[uuid.UUID, Merchant]
    merchant_keys: dict[str, str]
    tags: dict[uuid.UUID, Tag]
    tag_keys: dict[str, str]


async def load_staging_references(
    db: AsyncSession,
    user: User,
    accounts: Sequence[TransactionImportAccountMapping],
    categories: Sequence[TransactionImportCategoryMapping],
    merchants: Sequence[TransactionImportMerchantMapping] = (),
    tags: Sequence[TransactionImportTagMapping] = (),
) -> StagingReferences:
    """Acquire reference facts without validating or reordering declaration errors

    Args:
        db: Active caller-scoped staging session
        user: Authenticated importer
        accounts: Account mappings the request declares
        categories: Category mappings the request declares
        merchants: Merchant answers the request declares, which only the generic import has
        tags: Tag answers the request declares, which only the generic import has

    Returns:
        Complete request-local facts, with unavailable references absent
    """
    account_ids = {mapping.account_id for mapping in accounts if mapping.account_id is not None}
    creates = [mapping.create for mapping in accounts if mapping.create is not None]
    currencies, institutions = await load_import_account_references(
        db,
        {create.currency.upper() for create in creates},
        {create.institution_id for create in creates if create.institution_id is not None},
    )
    account_access = await load_account_access_lookup(db, account_ids, user.id)
    visible_categories = await load_visible_import_categories(
        db,
        {mapping.category_id for mapping in categories if mapping.category_id is not None},
        user.id,
    )
    usable_merchants = await load_usable_import_merchants(
        db,
        {mapping.merchant_id for mapping in merchants if mapping.merchant_id is not None},
        user.id,
    )
    merchant_keys = await load_import_name_keys(db, {mapping.source.strip() for mapping in merchants})
    usable_tags = await load_usable_import_tags(db, {mapping.tag_id for mapping in tags if mapping.tag_id is not None}, user.id)
    tag_keys = await load_import_name_keys(db, {mapping.source.strip() for mapping in tags})
    return StagingReferences(
        account_access,
        currencies,
        institutions,
        visible_categories,
        usable_merchants,
        merchant_keys,
        usable_tags,
        tag_keys,
    )


async def open_import_run(
    db: AsyncSession,
    user: User,
    expected_transaction_count: int,
    source: ImportRunSource,
    file_name: str | None = None,
    csv_layout: CsvImportLayout | None = None,
) -> ImportRun:
    """Open a run for a file about to be staged

    Args:
        db: Active database session
        user: Authenticated user running the import
        expected_transaction_count: Rows the whole file will write
        source: Importer opening the run, which decides what its rows hold and which commit writes them
        file_name: Name of the file the user picked, shown with the last import
        csv_layout: How a CSV file was read, which its commit saves for the account its rows go to

    Returns:
        The opened run

    Raises:
        HTTPException: Raised with 403 when the installed allowance check refuses the rows, before
            anything is opened or staged
    """
    # Asked here and never at the save, since a run that is staged and never saved has used its rows
    await require_import_rows(user.id, source, expected_transaction_count)
    run = ImportRun(
        owner_id=user.id,
        source=source,
        rules_mode=user.import_rules_mode if source in _FILE_RULES_SOURCES else None,
        expected_transaction_count=expected_transaction_count,
        file_name=file_name,
        csv_layout=None if csv_layout is None else csv_layout.model_dump(mode="json"),
        account_mappings={},
        category_mappings={},
        merchant_mappings={},
        tag_mappings={},
        budget_drafts=[],
        archive_account_sources=[],
    )
    db.add(run)
    await db.commit()
    return run


# The importers whose rows can wait for review. The user's choice of when rules apply decides it for them
_FILE_RULES_SOURCES = frozenset({ImportRunSource.GENERIC, ImportRunSource.OFX, ImportRunSource.QIF})


def is_run_abandoned(run: ImportRun) -> bool:
    """Whether a run went uncommitted for so long that it can no longer be saved"""
    return run.committed_at is None and run.created_at < datetime.now(UTC) - ABANDONED_RUN_AGE


def require_run_not_abandoned(run: ImportRun) -> None:
    """Refuse to save a run left uncommitted for so long that it can no longer be saved

    Raises:
        HTTPException: Raised with 422 when the run was abandoned before it was committed
    """
    # Refused rather than written, so an import its user has since brought in again cannot land a
    # second time. The page reads the refusal as nothing written, and that is true
    if is_run_abandoned(run):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="This import expired before it was saved",
        )


async def delete_expired_import_runs(db: AsyncSession) -> None:
    """Delete every user's runs that were abandoned before being committed or can no longer be undone

    Runs are secured to their owner, so the rule lives in a SECURITY DEFINER helper that reaches
    every user's rows. A committed run is kept for the undo window, even once a change has ended its
    undo, so a commit whose response was lost is still answered rather than saved twice. Deleting it
    keeps its transactions and only clears their link to it

    Args:
        db: Active database session
    """
    await db.execute(text(f"SELECT {PRUNE_EXPIRED_IMPORT_RUNS}()"))


async def delete_import_run(db: AsyncSession, user: User, run_id: uuid.UUID) -> None:
    """Drop a staged run and everything staged under it, whichever importer opened it

    Args:
        db: Active database session
        user: Authenticated user running the import
        run_id: Run to drop

    Returns:
        None

    Raises:
        HTTPException: Raised with 404 for a run that is not the caller's, 409 for one already
            committed, whose rows are in the ledger and are not this endpoint's to remove, and 409
            for one another request is working on
    """
    # Held for the same reason every other request holds it: read without the lock, a delete
    # arriving while a commit is running reads the run before it was stamped and then removes one
    # whose rows have just landed
    run = await load_uncommitted_run(db, run_id)
    await db.delete(run)
    await db.commit()


async def stage_run_batch(
    db: AsyncSession,
    user: User,
    run_id: uuid.UUID,
    sources: Collection[ImportRunSource],
    *,
    accounts: Sequence[TransactionImportAccountMapping],
    categories: Sequence[TransactionImportCategoryMapping],
    rows: Sequence[BaseModel],
    start_row_index: int,
    allows_outside_accounts: bool,
    merchants: Sequence[TransactionImportMerchantMapping] = (),
    tags: Sequence[TransactionImportTagMapping] = (),
) -> None:
    """Park one batch of a file against its run, after checking the mappings it declares

    Args:
        db: Active database session
        user: Authenticated user running the import
        run_id: Run the batch belongs to
        sources: Importers whose runs take this kind of batch
        accounts: Account mappings this batch's rows reference
        categories: Category mappings this batch's rows reference
        rows: The batch's rows, in the shape the run's importer stages
        start_row_index: Where the batch starts in the file
        allows_outside_accounts: Whether the importer can answer an account source as outside the
            tracked accounts
        merchants: Merchant answers the batch declares, which only the CSV import has
        tags: Tag answers the batch declares, which only the CSV and journal imports have

    Returns:
        None

    Raises:
        HTTPException: Raised with 404 for a run that is not the caller's or a mapped account they
            cannot reach, 409 for a run already committed or one another request is working on, and
            422 for a run an importer outside the sources opened, a batch reaching past the file's
            row count, an outside answer the importer cannot take, re-declaring a source
            differently, or declaring a mapping staging can already tell is unusable
    """
    run = await load_uncommitted_run(db, run_id, sources)
    require_batch_within_run(run, start_row_index, len(rows))

    references = await load_staging_references(db, user, accounts, categories, merchants, tags)
    for account_mapping in accounts:
        # Refused here rather than at the commit, which keeps the run open for the corrected answer
        if account_mapping.outside and not allows_outside_accounts:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The account source {account_mapping.source} cannot be answered as outside the tracked accounts",
            )
        await validate_account_mapping(db, user, account_mapping, references)
    for category_mapping in categories:
        await validate_category_mapping(db, user, category_mapping, references, allow_leave_for_review=run.rules_mode == ImportRulesMode.MANUAL)
    for merchant_mapping in merchants:
        await _validate_merchant_mapping(db, user, merchant_mapping, references)
    for tag_mapping in tags:
        await _validate_tag_mapping(db, user, tag_mapping, references)

    # Reassigned rather than mutated, since SQLAlchemy tracks a JSONB column by identity and would
    # not see a change made inside the dictionary it already holds
    run.account_mappings = merge_import_mappings(run.account_mappings, accounts, "Account source")
    run.category_mappings = merge_import_mappings(run.category_mappings, categories, "Category source")

    # Keyed by what matches a merchant name rather than by the spelling, since two spellings of one
    # name resolve to one merchant. Held apart this way, a batch answering "Amazon" and a later one
    # answering "AMAZON" differently are refused here rather than at the commit, where the run would
    # already hold both and every retry would answer the same
    run.merchant_mappings = merge_import_mappings(
        run.merchant_mappings,
        merchants,
        "Merchant source",
        get_key=references.merchant_keys.__getitem__,
    )

    # Keyed by what matches a tag name, for the same reason as the merchants
    run.tag_mappings = merge_import_mappings(
        run.tag_mappings,
        tags,
        "Tag source",
        get_key=references.tag_keys.__getitem__,
    )

    await insert_staged_rows(db, run, user.id, start_row_index, rows)
    await db.commit()


async def load_uncommitted_run(
    db: AsyncSession,
    run_id: uuid.UUID,
    sources: Collection[ImportRunSource] | None = None,
) -> ImportRun:
    """Return the caller's run, held for the rest of the transaction, when it is still open

    The row-level security policy is what scopes this to the caller, so another user's run is
    absent rather than refused

    Args:
        db: Active database session
        run_id: Run to load
        sources: Importers whose runs the request takes, or None for a request any run takes

    Returns:
        The open run

    Raises:
        HTTPException: Raised with 404 when there is no such run of the caller's, 409 when it has
            already been committed or another request is working on it, and 422 when an importer
            outside the sources opened it
    """
    run = await load_locked_run(db, run_id)
    if run is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import run not found")
    if run.committed_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This import has already been committed")
    if sources is not None:
        require_run_source(run, sources)
    return run


def require_run_source(run: ImportRun, sources: Collection[ImportRunSource]) -> None:
    """Refuse a request sent to a run an importer outside the request's sources opened

    Each kind of row is read by its own commit, so a row staged under the wrong one would be read
    as something it is not

    Args:
        run: Run the request names
        sources: Importers whose runs the request takes

    Raises:
        HTTPException: Raised with 422 when the run belongs to an importer outside the sources
    """
    if run.source not in sources:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"This import run is {describe_run_source(run.source)}",
        )


def require_batch_within_run(run: ImportRun, start_row_index: int, row_count: int) -> None:
    """Refuse a batch reaching past the number of rows its run was opened for

    Args:
        run: Run the batch belongs to
        start_row_index: Where the batch starts in the file
        row_count: Rows the batch carries

    Raises:
        HTTPException: Raised with 422 when the batch ends past the run's declared row count
    """
    last_row_index = start_row_index + row_count
    if last_row_index > run.expected_transaction_count:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"This batch reaches row {last_row_index} of an import declaring {run.expected_transaction_count}",
        )


def merge_import_mappings(
    stored: dict[str, Any],
    mappings: (
        Sequence[TransactionImportAccountMapping]
        | Sequence[TransactionImportCategoryMapping]
        | Sequence[TransactionImportMerchantMapping]
        | Sequence[TransactionImportTagMapping]
    ),
    label: str,
    get_key: Callable[[str], str] = lambda source: source,
) -> dict[str, Any]:
    """Merge one batch's mappings into what the run already holds, one entry per source

    Re-sending a batch merges the same answers again, which is why an identical re-declaration is
    accepted while a different one is refused

    The merged total is capped as well as each batch, because a batch cap alone bounds nothing: the
    same positions can be staged over and over, where the unique constraint absorbs the repeated
    rows while every batch adds more mappings to what the run holds

    Args:
        stored: Mappings the run already holds
        mappings: Mappings this batch declares
        label: What a source is called in a refusal
        get_key: What a source is held under, which is the trimmed source itself except for a merchant
            or tag name, where two spellings are one record and so one answer

    Returns:
        The merged mappings

    Raises:
        HTTPException: Raised with 422 when a source is declared differently from before, and when
            the run would end up holding more mappings than an import may declare
    """
    merged = dict(stored)

    for mapping in mappings:
        source = strip_import_text_or_raise(mapping.source, label)
        declared = mapping.model_dump(mode="json") | {"source": source}
        key = get_key(source)
        existing = merged.get(key)
        if existing is not None and existing != declared:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The {label.lower()} {source} is declared twice with different answers",
            )
        merged[key] = declared

    if len(merged) > MAX_IMPORT_MAPPINGS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"This import declares {len(merged)} distinct values for {label}, and the limit is {MAX_IMPORT_MAPPINGS}",
        )
    return merged


async def insert_staged_rows(
    db: AsyncSession,
    run: ImportRun,
    owner_id: uuid.UUID,
    start_row_index: int,
    rows: Sequence[BaseModel],
) -> None:
    """Park one batch's rows at their positions in the file

    A batch whose response was lost is sent again at the same positions, so the insert leaves the
    copies already staged alone rather than failing on them. A position keeps what it was first
    given even where the second copy differs, which only a caller writing its own requests can do

    Args:
        db: Active database session
        run: Run the rows belong to
        owner_id: Identifier for the user running the import
        start_row_index: Where the batch starts in the file
        rows: The batch's rows, in the shape the run's importer stages

    Returns:
        None
    """
    values = [
        {
            "id": uuid.uuid4(),
            "import_run_id": run.id,
            "owner_id": owner_id,
            "row_index": start_row_index + offset,
            "payload": row.model_dump(mode="json"),
        }
        for offset, row in enumerate(rows)
    ]
    await db.execute(
        insert(ImportStagedRow).values(values).on_conflict_do_nothing(constraint="uq_import_staged_row_run_index"),
    )


async def validate_account_mapping(
    db: AsyncSession,
    user: User,
    mapping: TransactionImportAccountMapping,
    references: StagingReferences,
) -> None:
    """Check one account mapping as far as staging can, without creating anything

    An existing account is only checked for read access here. Whether rows are written to it, which
    is what asks for write access to an unarchived account, depends on the rows of the whole file, so
    the commit is the first point that can tell

    Args:
        db: Active database session
        user: Authenticated user running the import
        mapping: Account source mapping from the batch
        references: Complete caller-local reference facts for this staging request

    Returns:
        None

    Raises:
        HTTPException: Raised with 404 when the account it states is one the user cannot reach, and
            with 422 when the mapping states no single account action, or states a currency,
            institution or account type that does not exist
    """
    source = strip_import_text_or_raise(mapping.source, "Account source")

    if mapping.outside:
        if mapping.account_id is not None or mapping.create is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The account source {source} must map to exactly one account action",
            )
        return

    if (mapping.account_id is None) == (mapping.create is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"The account source {source} must map to exactly one account action",
        )

    if mapping.account_id is not None:
        await check_account_access(
            db,
            mapping.account_id,
            user.id,
            PermissionLevel.READ,
            access_lookup=references.account_access,
        )
        return

    parse_import_account_type(mapping.create.account_type)
    await validate_import_account_currency(db, mapping.create.currency.upper(), existing_currencies=references.currencies)
    await validate_import_account_institution(db, mapping.create.institution_id, existing_institutions=references.institutions)


async def validate_category_mapping(
    db: AsyncSession,
    user: User,
    mapping: TransactionImportCategoryMapping,
    references: StagingReferences,
    *,
    allow_leave_for_review: bool = False,
) -> None:
    """Check one category mapping as far as staging can, without creating anything

    Args:
        db: Active database session
        user: Authenticated user running the import
        mapping: Category source mapping from the batch
        references: Complete caller-local reference facts for this staging request
        allow_leave_for_review: Whether the run was opened on applying rules by hand, the only run that can leave a category for review

    Returns:
        None

    Raises:
        HTTPException: Raised with 422 when the mapping states no single category action, leaves a
            category for review on a run that applies rules automatically, states a category the
            user cannot see, or states a kind that does not exist
    """
    source = strip_import_text_or_raise(mapping.source, "Category source")

    if [mapping.category_id is not None, mapping.create is not None, mapping.leave_for_review].count(True) != 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"The category source {source} must map to exactly one category action",
        )

    if mapping.leave_for_review:
        if not allow_leave_for_review:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The category source {source} can only be left for review when you apply rules yourself",
            )
        return

    if mapping.category_id is not None:
        await get_visible_import_category(db, mapping.category_id, user.id, categories_by_id=references.categories)
        return

    parse_import_category_kind(mapping.create.kind)


async def _validate_merchant_mapping(
    db: AsyncSession,
    user: User,
    mapping: TransactionImportMerchantMapping,
    references: StagingReferences,
) -> None:
    """Check one merchant mapping as far as staging can, without creating anything

    Args:
        db: Active database session
        user: Authenticated user running the import
        mapping: Merchant name answered in the batch
        references: Complete caller-local reference facts for this staging request

    Returns:
        None

    Raises:
        HTTPException: Raised with 422 when the mapping states no single merchant action, and when
            it points at a merchant this import cannot use
    """
    source = strip_import_text_or_raise(mapping.source, "Merchant source")

    stated_actions = (mapping.merchant_id is not None) + (mapping.create is not None) + mapping.skip
    if stated_actions != 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"The merchant source {source} must map to exactly one merchant action",
        )

    if mapping.merchant_id is not None:
        await require_usable_import_merchant(db, mapping.merchant_id, user.id, merchants_by_id=references.merchants)


async def _validate_tag_mapping(
    db: AsyncSession,
    user: User,
    mapping: TransactionImportTagMapping,
    references: StagingReferences,
) -> None:
    """Check one tag mapping as far as staging can, without creating anything

    Args:
        db: Active database session
        user: Authenticated user running the import
        mapping: Tag name answered in the batch
        references: Complete caller-local reference facts for this staging request

    Returns:
        None

    Raises:
        HTTPException: Raised with 422 when the mapping states no single tag action, and when it
            points at a tag this import cannot use
    """
    source = strip_import_text_or_raise(mapping.source, "Tag source")

    stated_actions = (mapping.tag_id is not None) + (mapping.create is not None) + mapping.skip
    if stated_actions != 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"The tag source {source} must map to exactly one tag action",
        )

    if mapping.tag_id is not None:
        await require_usable_import_tag(db, mapping.tag_id, source, user.id, tags_by_id=references.tags)
