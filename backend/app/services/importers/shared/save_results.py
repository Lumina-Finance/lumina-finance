"""What every import's save does once its rows are written: mark caches changed and build the summary"""

import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.import_run import TransactionImportResponse
from app.services.cache_state import mark_accounts_changed, mark_user_cache_changed
from app.services.importers.shared.lookups import ImportLookups
from app.services.importers.shared.stats import ImportStats


async def mark_import_caches_changed(
    db: AsyncSession,
    user_id: uuid.UUID,
    first_import_date_by_account_id: dict[uuid.UUID, date],
) -> None:
    """Mark the importing user and everyone sharing an account it wrote to changed after importing transactions

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        first_import_date_by_account_id: Earliest imported transaction date by affected account ID

    Returns:
        None
    """
    await mark_user_cache_changed(db, user_id)
    await mark_accounts_changed(db, first_import_date_by_account_id)


def build_import_summary[Summary: TransactionImportResponse](
    summary_type: type[Summary],
    *,
    transactions_created: int,
    stats: ImportStats,
    import_lookups: ImportLookups,
    first_import_date_by_account_id: dict[uuid.UUID, date],
    **own_fields: object,
) -> Summary:
    """Build the summary a save returns, with the fields only its importer reports added

    Args:
        summary_type: The importer's summary, which extends the one every import returns
        transactions_created: Transactions the save wrote
        stats: Import summary counters updated during the import
        import_lookups: Lookup maps the rows were written from
        first_import_date_by_account_id: Earliest imported transaction date by affected account ID
        **own_fields: The fields the importer's summary adds

    Returns:
        Summary with created, reused, and affected account details
    """
    return summary_type(
        transactions_created=transactions_created,
        accounts_created=stats.accounts_created,
        accounts_reused=stats.accounts_reused,
        categories_created=stats.categories_created,
        categories_reused=stats.categories_reused,
        merchants_created=stats.merchants_created,
        merchants_reused=stats.merchants_reused,
        tags_created=stats.tags_created,
        tags_reused=stats.tags_reused,
        # Sorted so every import lists the same accounts in the same order, whatever order its rows
        # reached them in
        affected_account_ids=sorted(first_import_date_by_account_id, key=str),
        account_source_ids={source: account.id for source, account in import_lookups.accounts_by_source.items()},
        category_source_ids={source: category.id for source, category in import_lookups.categories_by_source.items()},
        created_account_ids=stats.created_account_ids,
        created_category_ids=stats.created_category_ids,
        created_merchant_ids=stats.created_merchant_ids,
        created_tag_ids=stats.created_tag_ids,
        **own_fields,
    )
