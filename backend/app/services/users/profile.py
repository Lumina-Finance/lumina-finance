"""Building the profile the app serves for a user"""

from app.models.user import User
from app.schemas.user import ReadOnlyNotice, UserProfile
from app.services.allowance.currency import find_foreign_currencies_reason
from app.services.read_only.changes import find_read_only_for_display


async def build_user_profile(user: User) -> UserProfile:
    """Return a user's profile, with the allowance check's sentence refusing other currencies and the read-only check's answer

    Args:
        user: The signed-in user
    """
    profile = UserProfile.model_validate(user)
    profile.foreign_currencies_refusal = await find_foreign_currencies_reason(user.id)
    read_only = await find_read_only_for_display(user.id)
    if read_only is not None:
        profile.read_only = ReadOnlyNotice(
            title=read_only.title, reason=read_only.reason, link_label=read_only.link_label, link_url=read_only.link_url
        )
    return profile
