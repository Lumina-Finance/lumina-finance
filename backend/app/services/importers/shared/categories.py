"""Transaction import category mapping"""

import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import String, column, func, literal_column, select, text, values
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.base import CategoryKind
from app.models.category import Category
from app.models.group import GroupMember
from app.models.user import User
from app.schemas.import_run import TransactionImportCategoryMapping, TransactionImportCreateCategory
from app.services.allowance.require import require_allowance
from app.services.importers.shared.insertion_helpers import insert_import_records_if_absent
from app.services.importers.shared.stats import ImportStats
from app.services.importers.shared.validation_helpers import strip_import_text_or_raise


@dataclass
class ImportCategoryNameFacts:
    """Keep database storage keys and current reusable categories within one resolver

    Attributes:
        keys_by_name: PostgreSQL lower storage keys for each requested trimmed spelling
        categories_by_key: Personal-preferred or system category keyed by database lower name
    """

    keys_by_name: dict[str, str]
    categories_by_key: dict[str, Category]


async def _load_import_category_name_facts(
    db: AsyncSession,
    user_id: uuid.UUID,
    names: set[str],
) -> ImportCategoryNameFacts:
    """Acquire reusable candidates using the database's category name key

    Args:
        db: Active caller-scoped import session
        user_id: Authenticated caller whose personal categories take precedence
        names: Requested trimmed category names without deciding their validity

    Returns:
        Database storage keys and candidates matching the category unique indexes
    """
    facts = ImportCategoryNameFacts({}, {})
    if not names:
        return facts
    requested = values(column("name", String), name="import_category_names").data([(name,) for name in sorted(names)])

    # Lower both operands in PostgreSQL so the lookup agrees with its unique indexes
    rows = (
        await db.execute(
            select(Category, requested.c.name, func.lower(requested.c.name))
            .select_from(
                requested.outerjoin(
                    Category,
                    (func.lower(Category.name) == func.lower(requested.c.name))
                    & (Category.is_system.is_(True) | ((Category.owner_id == user_id) & Category.group_id.is_(None))),
                ),
            )
            .order_by(Category.is_system.asc())
        )
    ).all()
    for category, name, key in rows:
        facts.keys_by_name[name] = key
        if category is not None:
            facts.categories_by_key.setdefault(key, category)
    return facts


async def get_or_create_import_categories_by_source(
    db: AsyncSession,
    user: User,
    mappings: list[TransactionImportCategoryMapping],
    stats: ImportStats,
) -> dict[str, Category]:
    """Return category rows keyed by import source

    Existing category mappings are checked against user-visible categories,
    while create mappings reuse a matching personal or system category before
    creating a new personal category

    Args:
        db: Active database session
        user: Authenticated user running the import
        mappings: Category source mappings from the import payload
        stats: Import summary counters updated while categories are matched or created

    Returns:
        Category rows keyed by trimmed category source
    """
    # The file's own mistakes come first, so the user is told to fix them rather than refused
    _check_category_mappings(mappings)
    mappings = [mapping for mapping in mappings if not mapping.leave_for_review]

    categories_by_source: dict[str, Category] = {}

    # Preload facts but keep source validation, kind checks and writes in declaration order
    categories_by_id = await load_visible_import_categories(
        db, {mapping.category_id for mapping in mappings if mapping.category_id is not None}, user.id
    )
    name_facts = await _load_import_category_name_facts(
        db, user.id, {mapping.create.name.strip() for mapping in mappings if mapping.create is not None}
    )

    # Asked once for the categories no existing one is reused for, before any is written, so a
    # refusal saves nothing. Two names that differ only in capitals make one category between them
    new_keys = {
        key
        for mapping in mappings
        if mapping.create is not None and (key := name_facts.keys_by_name[mapping.create.name.strip()]) not in name_facts.categories_by_key
    }
    if new_keys:
        await require_allowance(db, user.id, AllowanceKind.CATEGORY, adding=len(new_keys))

    # Build each declared category source once so import rows can use a stable lookup map
    for mapping in mappings:
        source = strip_import_text_or_raise(mapping.source, "Category source")
        categories_by_source[source] = await _get_or_create_import_category_for_mapping(
            db,
            user.id,
            mapping,
            source,
            stats,
            categories_by_id,
            name_facts,
        )
    return categories_by_source


def _check_category_mappings(mappings: list[TransactionImportCategoryMapping]) -> None:
    """Refuse a source listed twice or a mapping that doesn't name exactly one category action, before any category is read or written

    Raises:
        HTTPException: Raised with 422 for the first mapping at fault
    """
    sources: set[str] = set()
    for mapping in mappings:
        source = strip_import_text_or_raise(mapping.source, "Category source")
        if source in sources:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"The category source {source} is listed more than once"
            )
        sources.add(source)

        if [mapping.category_id is not None, mapping.create is not None, mapping.leave_for_review].count(True) != 1:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"The category source {source} must map to exactly one category action",
            )


async def _get_or_create_import_category_for_mapping(
    db: AsyncSession,
    user_id: uuid.UUID,
    mapping: TransactionImportCategoryMapping,
    source: str,
    stats: ImportStats,
    categories_by_id: dict[uuid.UUID, Category],
    name_facts: ImportCategoryNameFacts,
) -> Category:
    """Return the category selected by one import category source mapping

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        mapping: Category source mapping from the import payload
        source: Trimmed category source used in validation messages
        stats: Import summary counters updated when a category is reused or created
        categories_by_id: Complete caller-visible category ID facts for this resolver invocation
        name_facts: Database name keys and reusable candidates updated after each creation

    Returns:
        Existing or newly created category row for the import source

    Raises:
        HTTPException: Raised with 422 when the existing category can't be used
    """
    if mapping.category_id is not None:
        category = await get_visible_import_category(db, mapping.category_id, user_id, categories_by_id=categories_by_id)
        stats.reused_category_ids.add(category.id)
        return category

    return await _get_or_create_personal_import_category(db, user_id, mapping.create, stats, name_facts)


def get_import_category_scope_filter(user_id: uuid.UUID):
    """Return the existing system, personal and member-group category visibility predicate

    Args:
        user_id: Authenticated importer whose personal and group categories may be used

    Returns:
        SQL predicate matching the importer's visible categories
    """
    group_ids = select(GroupMember.group_id).where(GroupMember.user_id == user_id).scalar_subquery()
    return Category.is_system.is_(True) | ((Category.owner_id == user_id) & (Category.group_id.is_(None))) | Category.group_id.in_(group_ids)


async def load_visible_import_categories(
    db: AsyncSession,
    category_ids: set[uuid.UUID],
    user_id: uuid.UUID,
) -> dict[uuid.UUID, Category]:
    """Read all selected category references under the importer's existing visibility rule

    Args:
        db: Active caller-scoped database session
        category_ids: Unique references declared by this request
        user_id: Authenticated importer used by the visibility predicate

    Returns:
        Visible categories by ID, with absent or inaccessible references omitted
    """
    if not category_ids:
        return {}

    # Acquire visible references in one read while validation retains declaration order
    categories = (
        (
            await db.execute(
                select(Category).where(
                    Category.id.in_(category_ids),
                    get_import_category_scope_filter(user_id),
                )
            )
        )
        .scalars()
        .all()
    )
    return {category.id: category for category in categories}


async def get_visible_import_category(
    db: AsyncSession,
    category_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    categories_by_id: dict[uuid.UUID, Category] | None = None,
) -> Category:
    """Return an existing category visible to the importing user

    Args:
        db: Active database session
        category_id: Existing category ID selected for an import source
        user_id: Identifier for the user running the import
        categories_by_id: Optional complete caller-visible reference lookup for this request

    Returns:
        Category row visible to the importing user

    Raises:
        HTTPException: Raised with 422 when the category is not visible
    """
    if categories_by_id is None:
        # Fetch the selected category only if it is system, personal, or in one of the user's groups
        result = await db.execute(
            select(Category).where(
                Category.id == category_id,
                get_import_category_scope_filter(user_id),
            )
        )
        category = result.scalar_one_or_none()
    else:
        category = categories_by_id.get(category_id)
    if category is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Category not found")
    return category


async def _get_or_create_personal_import_category(
    db: AsyncSession,
    user_id: uuid.UUID,
    create: TransactionImportCreateCategory,
    stats: ImportStats,
    name_facts: ImportCategoryNameFacts,
) -> Category:
    """Return a matching category or create a personal import category

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        create: New category fields from the import mapping
        stats: Import summary counters updated when a category is reused or created
        name_facts: Request-local database keys and candidates including earlier declarations

    Returns:
        Existing or newly created category row
    """
    kind = parse_import_category_kind(create.kind)
    name = strip_import_text_or_raise(create.name, "Category name")

    key = name_facts.keys_by_name[name]
    existing = name_facts.categories_by_key.get(key)
    if existing is not None:
        return _reuse_import_category(existing, kind, name, stats)

    inserted = await insert_import_records_if_absent(
        db,
        Category,
        [{"owner_id": user_id, "group_id": None, "name": name, "kind": kind, "icon": create.icon}],
        index_elements=[Category.owner_id, literal_column("lower(name)")],
        index_where=text("owner_id IS NOT NULL AND group_id IS NULL"),
    )
    if inserted:
        category = inserted[0]
        stats.categories_created += 1
        stats.created_category_ids.append(category.id)
        name_facts.categories_by_key[key] = category
        return category

    # Nothing was written, so this name was taken between the lookup above and the insert, by
    # another import or by the user in another tab. It is reused exactly as it would have been had
    # it been there all along, the kind check included, rather than the insert failing the file
    created_elsewhere = await _select_reusable_import_category(db, user_id, name)
    if created_elsewhere is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Category could not be created or found: {name}",
        )
    category = _reuse_import_category(created_elsewhere, kind, name, stats)
    name_facts.categories_by_key[key] = category
    return category


async def _select_reusable_import_category(db: AsyncSession, user_id: uuid.UUID, name: str) -> Category | None:
    """Return the category an import create mapping would reuse rather than write

    Args:
        db: Active database session
        user_id: Identifier for the user running the import
        name: Trimmed name the mapping asked to create

    Returns:
        The category to reuse, or None where the name is free
    """
    # Compared with capitals folded, so a file spelling it GROCERIES reuses the user's Groceries
    # rather than writing a second one the category routes would have refused. A user's own category
    # wins over one that ships with the app, which is what the ordering settles
    result = await db.execute(
        select(Category)
        .where(
            func.lower(Category.name) == func.lower(name),
            Category.is_system.is_(True) | ((Category.owner_id == user_id) & (Category.group_id.is_(None))),
        )
        .order_by(Category.is_system.asc())
        .limit(1),
    )
    return result.scalar_one_or_none()


def _reuse_import_category(existing: Category, kind: CategoryKind, name: str, stats: ImportStats) -> Category:
    """Take an existing category for an import source, refusing one recording the other direction

    Args:
        existing: Category found for the name the mapping asked to create
        kind: Kind the mapping asked for
        name: Trimmed name the mapping asked to create
        stats: Import summary counters updated when a category is reused

    Returns:
        The category to file the source's rows under

    Raises:
        HTTPException: Raised with 422 when the existing category records the other direction
    """
    if existing.kind != kind:
        # Worded as the import screens word the same check, which the server repeats for a category
        # created elsewhere after the screen last read the user's categories
        existing_kind = existing.kind.value
        article = "a" if existing.kind == CategoryKind.TRANSFER else "an"
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                f"{existing.name} is already {article} {existing_kind} category, "
                f"so {name} cannot be created with another type. "
                f"Match it to {existing.name}, or set its type to {existing_kind.capitalize()}"
            ),
        )
    stats.reused_category_ids.add(existing.id)
    return existing


def parse_import_category_kind(value: str) -> CategoryKind:
    """Return a category kind enum for an import-created category

    Args:
        value: Raw category kind value from the import payload

    Returns:
        Parsed category kind enum

    Raises:
        HTTPException: Raised with 422 when the category kind is unsupported
    """
    try:
        return CategoryKind(value)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid category kind") from exc
