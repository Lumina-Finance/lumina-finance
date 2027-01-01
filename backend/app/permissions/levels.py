"""Permission level comparison helpers"""

from collections.abc import Collection

from fastapi import HTTPException, status

from app.models.base import PermissionLevel

_LEVEL_RANK = {
    PermissionLevel.READ: 0,
    PermissionLevel.WRITE: 1,
    PermissionLevel.ADMIN: 2,
}


def is_permission_level_at_least(granted_level: PermissionLevel, required_level: PermissionLevel) -> bool:
    """Return whether a granted permission level satisfies a required level

    Args:
        granted_level: Permission level assigned to the user
        required_level: Minimum permission level required by the operation

    Returns:
        Whether the granted level is equal to or higher than the required level
    """
    is_sufficient = _LEVEL_RANK[granted_level] >= _LEVEL_RANK[required_level]
    return is_sufficient


def require_granted_level(granted_levels: Collection[PermissionLevel], required_level: PermissionLevel, *, not_found_detail: str) -> None:
    """Refuse someone a record's owner gave too little access to, or none

    Args:
        granted_levels: Every level the person holds on the record, one for each group it is shared with
            them through. The highest counts
        required_level: Minimum permission level required by the operation
        not_found_detail: What someone with no access is told, the same as for a record that doesn't exist

    Raises:
        HTTPException: Raised with 404 when the person holds no level, and with 403 when none is high enough
    """
    if not granted_levels:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=not_found_detail)
    if not any(is_permission_level_at_least(level, required_level) for level in granted_levels):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")
