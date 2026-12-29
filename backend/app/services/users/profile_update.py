"""Updating the signed-in user's profile"""

from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.models.currency import Currency
from app.models.user import User
from app.read_only_hook import find_read_only
from app.schemas.user import UpdateProfileRequest, UserProfile
from app.services.allowance.require import require_feature
from app.services.bank_sync.schedule import move_daily_syncs
from app.services.cache_state import mark_user_cache_changed
from app.services.read_only.changes import read_only_refusal
from app.services.users.profile import build_user_profile
from app.sync_interval_hook import find_sync_interval_or_daily

# Fields a request may leave out but never set to null
NON_NULLABLE_FIELDS = {
    "first_name",
    "tz",
    "base_currency",
    "date_format",
    "import_rules_mode",
    "import_rules_either_direction",
    "bank_sync_time",
}

# Fields whose change alters what the user's data shows or how it comes in: the main currency converts
# every total, the timezone decides today, the two import rules settings decide what an import saves, and
# the daily sync time decides when bank data comes in
DATA_SETTING_FIELDS = ("base_currency", "tz", "import_rules_mode", "import_rules_either_direction", "bank_sync_time")

# Fields whose change moves when each of the user's bank links next syncs on its own
SYNC_TIME_FIELDS = ("tz", "bank_sync_time")


async def update_user_profile(db: AsyncSession, user: User, data: UpdateProfileRequest) -> UserProfile:
    """Change the fields a request sets on a user's profile and return the profile

    Args:
        db: Active database session
        user: The signed-in user
        data: The fields to change

    Raises:
        HTTPException: 422 when a field that cannot be empty is set to null or the main currency
            does not exist, or 403 when the user is read only and the request changes the main
            currency, timezone, an import rules setting or daily sync time, or when the installed allowance check refuses
            a change of main currency, with its reason as the detail. Nothing is changed then
    """
    updates = data.model_dump(exclude_unset=True)
    if not updates:
        return await build_user_profile(user)

    null_fields = [field for field in NON_NULLABLE_FIELDS if field in updates and updates[field] is None]
    if null_fields:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Cannot set to null: {', '.join(sorted(null_fields))}",
        )

    # A read-only user keeps their name, picture and date format, but not a setting that changes what their data shows
    changes_data_setting = any(field in updates and updates[field] != getattr(user, field) for field in DATA_SETTING_FIELDS)
    if changes_data_setting and await find_read_only(user.id) is not None:
        raise read_only_refusal()

    if "base_currency" in updates:
        # Fetch the target currency so users cannot save an unsupported base currency
        result = await db.execute(select(Currency).where(Currency.id == updates["base_currency"]))
        if not result.scalar_one_or_none():
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid currency code")

        # Asked once the change is valid and before anything is saved, and only for a different currency
        if updates["base_currency"] != user.base_currency:
            await require_feature(user.id, AllowanceKind.MAIN_CURRENCY_CHANGE)

    # Compared before the change is applied, so a save that resends the same values leaves each link's next sync as it was
    moves_sync_time = any(field in updates and updates[field] != getattr(user, field) for field in SYNC_TIME_FIELDS)

    # Asked before the profile row is written, so a slow check never holds its lock. One that fails
    # reads as the daily schedule, since the profile change can't wait for it
    interval = await find_sync_interval_or_daily(user.id) if moves_sync_time else None
    for field, value in updates.items():
        setattr(user, field, value)
    if moves_sync_time:
        await db.flush()
        await move_daily_syncs(db, user.id, now=datetime.now(UTC), interval=interval)

    await mark_user_cache_changed(db, user.id)
    await db.commit()
    return await build_user_profile(user)
