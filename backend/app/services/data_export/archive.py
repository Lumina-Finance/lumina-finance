"""The ZIP archive of a user's data, made a part at a time"""

import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.allowance_hook import AllowanceKind
from app.export_ceiling_hook import get_full_export_ceiling
from app.models.user import User
from app.services.allowance.require import require_export
from app.services.csv_export import EXPORT_CHUNK_SIZE, UTF8_BYTE_ORDER_MARK, count_rows, write_csv_rows
from app.services.data_export.date_range import ExportDateRange, refuse_range_over_ceiling, validate_date_range
from app.services.data_export.files import DATA_EXPORT_FILES, SYNC_WRITTEN_FILES
from app.services.data_export.references import ExportReferences, load_references
from app.services.data_export.zip_parts import ZipPartWriter, ZipProgress
from app.services.export_parts import (
    KIND_DATA,
    ExportPart,
    compute_fingerprint,
    hash_request,
    is_part_full,
    open_snapshot,
    open_token,
    require_unchanged,
    seal_token,
    start_state,
)
from app.utils.dates import resolve_timezone

ZIP_MEDIA_TYPE = "application/zip"


async def refuse_range_too_large(db: AsyncSession, user_id: uuid.UUID, date_range: ExportDateRange) -> None:
    """Refuse a range in the wrong order or holding more dated rows than the install's ceiling, before any row is read

    The copy taken on the way out asks this before its identity check, so a refused range leaves the check unspent

    Raises:
        HTTPException: Raised with 422 for a start after the end, or for a range over the ceiling
    """
    validate_date_range(date_range)
    ceiling = get_full_export_ceiling()
    if ceiling is not None:
        await refuse_range_over_ceiling(db, user_id, date_range, ceiling)


async def export_data_part(db: AsyncSession, user: User, date_range: ExportDateRange, *, leaving: bool, part: str | None) -> ExportPart:
    """Make one part of an archive of what the user owns in a date range

    The transaction authentication opened is ended, and the part opens its own as a read-only snapshot.
    The bank sync worker keeps writing while the files are produced, so without one a file could show a
    transaction another is missing. Every part reads inside a snapshot of its own, so the first part
    records a fingerprint of what the files hold and each later part stops the export when it finds the
    data changed

    Args:
        db: Active database session. It must stay open and untouched while the part is made
        user: Authenticated user exporting their data
        date_range: The days the files of dated rows keep. Every other row is exported whole. Every part
            of one export carries the same range
        leaving: Whether the export is the one taken on the way out of the profile, which the installed
            check is never asked about. The caller has already confirmed the user's identity
        part: The token the previous part answered with, or None for the first part

    Returns:
        The part's bytes, the download's filename and the token for the next part when one remains

    Raises:
        HTTPException: Raised with 422 for a start after the end, or for a range holding more dated
            rows than the install's ceiling, before any row is read
        HTTPException 403: The installed check refused the export, before any row was read
        HTTPException 409: The user's data changed since the first part
        HTTPException 410: The token is not this export's to continue or has expired
    """
    validate_date_range(date_range)

    # Read before the snapshot opens, since ending the transaction expires every loaded object
    user_id = user.id
    timezone = resolve_timezone(user.tz)
    request_hash = hash_request({"leaving": leaving, "start": _iso(date_range.start), "end": _iso(date_range.end)})
    state = open_token(part, user_id=user_id, kind=KIND_DATA, request_hash=request_hash) if part is not None else None

    await open_snapshot(db)
    if state is None:
        # A range refused for its size is no export, so the allowance check is asked only once it fits
        await refuse_range_too_large(db, user_id, date_range)
        if not leaving:
            await require_export(user_id, AllowanceKind.FULL_EXPORT, 1)
    references = await load_references(db, user_id, date_range)
    counts = [await count_rows(db, file.query(user_id, date_range)) for file in DATA_EXPORT_FILES]
    watched = [file.query(user_id, date_range) for file in DATA_EXPORT_FILES if file.name in SYNC_WRITTEN_FILES]
    fingerprint = await compute_fingerprint(db, user_id, counts, watched)
    if state is None:
        state = start_state(user_id, KIND_DATA, request_hash, fingerprint)
    else:
        require_unchanged(state, fingerprint)

    moment = state.started_at.astimezone(timezone)
    writer = ZipPartWriter([file.name for file in DATA_EXPORT_FILES], moment.timetuple()[:6], state.archive or ZipProgress())
    index, sent = await _write_files(db, writer, user_id, date_range, references, counts, state.file_index, state.rows_sent)

    done = index == len(DATA_EXPORT_FILES)
    if done:
        writer.finish_archive()
    next_token = None if done else seal_token(replace(state, file_index=index, rows_sent=sent, archive=writer.progress))
    return ExportPart(
        writer.take(),
        _get_filename(date_range, moment.date()),
        ZIP_MEDIA_TYPE,
        next_token,
        state.part_index,
        rows_done=sum(counts[:index]) + sent,
        rows_total=sum(counts),
    )


def _iso(day: date | None) -> str | None:
    return day.isoformat() if day is not None else None


def _get_filename(date_range: ExportDateRange, today: date) -> str:
    """Name the download after its range, or after the user's today when it holds all time"""
    if date_range.start is not None and date_range.end is not None:
        days = f"{date_range.start.isoformat()}-to-{date_range.end.isoformat()}"
    elif date_range.start is not None:
        days = f"from-{date_range.start.isoformat()}"
    elif date_range.end is not None:
        days = f"until-{date_range.end.isoformat()}"
    else:
        days = today.isoformat()
    return f"lumina-finance-export-{days}.zip"


async def _write_files(
    db: AsyncSession,
    writer: ZipPartWriter,
    user_id: uuid.UUID,
    date_range: ExportDateRange,
    references: ExportReferences,
    counts: Sequence[int],
    index: int,
    sent: int,
) -> tuple[int, int]:
    """Write files into the part until its budget is reached or the last file ends

    Returns:
        The file the next part carries on in and how many of its rows are already sent
    """
    size = 0
    while index < len(DATA_EXPORT_FILES) and not is_part_full(size):
        file = DATA_EXPORT_FILES[index]
        if sent == 0:
            writer.start_entry()
            header = (UTF8_BYTE_ORDER_MARK + write_csv_rows([file.header])).encode()
            writer.write(header)
            size += len(header)

        # Rows are read from where the last part stopped, and the cursor is closed once the budget is reached
        if sent < counts[index]:
            query = file.query(user_id, date_range).offset(sent).execution_options(yield_per=EXPORT_CHUNK_SIZE)
            result = await db.stream(query)
            try:
                async for rows in result.partitions():
                    for cells in await file.cells(db, rows, references):
                        data = write_csv_rows([cells]).encode()
                        writer.write(data)
                        size += len(data)
                        sent += 1
                        if is_part_full(size) or sent == counts[index]:
                            break
                    if is_part_full(size) or sent == counts[index]:
                        break
            finally:
                await result.close()

        if sent == counts[index]:
            writer.finish_entry()
            index, sent = index + 1, 0
        else:
            writer.pause_entry()
    return index, sent
