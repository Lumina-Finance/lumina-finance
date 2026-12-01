"""A supported point to say how many rows one export may carry

Code built on the app sets the ceilings with set_export_ceilings. Before the full data export, or the
transactions CSV export, reads any row, the app counts the rows the request would export and refuses
one over its ceiling. With no ceiling set, every export is served whatever its size
"""

_full_export_rows: int | None = None
_csv_export_rows: int | None = None


def set_export_ceilings(*, full_export_rows: int | None = None, csv_export_rows: int | None = None) -> None:
    """Set the most rows an export may carry, replacing any ceilings set before

    Args:
        full_export_rows: The most dated rows one full data export may carry, counting the transactions,
            budget periods and dated bank items its date range keeps. None for no ceiling
        csv_export_rows: The most rows one transactions CSV export may carry. None for no ceiling

    Raises:
        ValueError: A ceiling is below one
    """
    for name, ceiling in (("full_export_rows", full_export_rows), ("csv_export_rows", csv_export_rows)):
        if ceiling is not None and ceiling < 1:
            raise ValueError(f"{name} must be at least 1, not {ceiling}")
    global _full_export_rows, _csv_export_rows
    _full_export_rows = full_export_rows
    _csv_export_rows = csv_export_rows


def get_full_export_ceiling() -> int | None:
    """Return the most rows a full data export may carry, or None when there is no ceiling"""
    return _full_export_rows


def get_csv_export_ceiling() -> int | None:
    """Return the most rows a transactions CSV export may carry, or None when there is no ceiling"""
    return _csv_export_rows
