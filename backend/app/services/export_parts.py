"""What every export that reaches the browser in parts shares

An export is answered as a chain of parts, each its own request. The first part carries no token, and every
part but the last answers with the token the next request presents. Nothing is kept on the server between
parts: the token holds where the export stands, signed so a browser can only hand it back as it got it

Each part reads inside a snapshot of its own. The first part records a fingerprint of what the export will
read, and every later part reads the fingerprint again and stops the export when it differs, so a file made
of several parts never mixes two states of the user's data
"""

import base64
import functools
import hashlib
import hmac
import json
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import HTTPException, Response, status
from sqlalchemy import Select, func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.bank_transaction_key import resolve_key
from app.models.cache_state import UserCacheState
from app.services.data_export.zip_parts import EntryProgress, ZipProgress

EXPORT_PART_HEADER = "Export-Part"
# Every part answers with its place, 0 for the first, and the last answers with the mark that ends the
# export, so a browser saves a file only when it has seen the end and not when a header went missing
EXPORT_PART_INDEX_HEADER = "Export-Part-Index"
EXPORT_LAST_PART_HEADER = "Export-Last-Part"
EXPORT_NEXT_PART_HEADER = "Export-Next-Part"
# Every part also says how many rows the parts so far hold and how many the export holds in all, so the
# browser can show how far the export has got and how long is left
EXPORT_ROWS_DONE_HEADER = "Export-Rows-Done"
EXPORT_ROWS_TOTAL_HEADER = "Export-Rows-Total"

# Separates this use of the server key from every other, so no value made for another purpose is a valid token
_TOKEN_KEY_LABEL = b"export-part"

# How much CSV text a part holds before it ends, checked after each row, so a part is never longer than the
# budget by more than one row. The largest row the schemas allow is a small fraction of it, and an export
# of tens of thousands of rows takes a few dozen parts. A part that ends a file or the export is shorter
PART_BUDGET_BYTES = 2 * 1024 * 1024

# How long a token is accepted after the part that issued it, so a browser that stopped asking cannot
# resume much later, and the longest an export may run from its first part
TOKEN_LIFETIME = timedelta(minutes=10)
EXPORT_LIFETIME = timedelta(hours=2)

EXPORT_STOPPED_DETAIL = "This export took too long. Please try again with a shorter date range, or try again later"
DATA_CHANGED_DETAIL = "Your data changed during the export, so the export stopped without a file. Please export again"

# What the export reads. The token names it, so a token made for one export never continues another
KIND_DATA = "data"
KIND_TRANSACTIONS = "transactions"


@dataclass(frozen=True)
class ExportState:
    """Where an export stands between two parts

    Attributes:
        user_id: The user the export belongs to
        kind: What the export reads, so a token for one export never continues another
        request_hash: A hash of the request that started the export, such as its filters, so a token
            never continues an export of something else
        fingerprint: What the export's data looked like when it began
        started_at: When the first part was made
        file_index: The file the next part carries on in, 0 for an export of one file
        rows_sent: How many rows of that file earlier parts hold
        archive: Where the archive being written stands, for an export that is a ZIP
        part_index: The place of the part being made, 0 for the first
    """

    user_id: uuid.UUID
    kind: str
    request_hash: str
    fingerprint: str
    started_at: datetime
    file_index: int = 0
    rows_sent: int = 0
    archive: ZipProgress | None = None
    part_index: int = 0


@dataclass(frozen=True)
class ExportPart:
    """One part of an export, with what its response carries.

    Those are its bytes, how to name the download, its place, the token for the part after it, and how many rows
    this and the earlier parts hold out of the export's total.
    """

    body: bytes
    filename: str
    media_type: str
    next_token: str | None
    index: int
    rows_done: int
    rows_total: int


def is_part_full(size: int) -> bool:
    """Return whether a part that holds this many bytes of CSV text has reached its budget"""
    return size >= PART_BUDGET_BYTES


def hash_request(request: Any) -> str:
    """Return a hash naming what an export was asked for

    Args:
        request: The filters or the selection as plain values, equal for two requests that ask for the same rows
    """
    return hashlib.sha256(json.dumps(request, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def part_response(part: ExportPart) -> Response:
    """Wrap a part as the response that is never cached, with its place, rows so far and the token for the next part, or the mark of the last"""
    headers = {
        "Content-Disposition": f'attachment; filename="{part.filename}"',
        "Cache-Control": "no-store",
        EXPORT_PART_INDEX_HEADER: str(part.index),
        EXPORT_ROWS_DONE_HEADER: str(part.rows_done),
        EXPORT_ROWS_TOTAL_HEADER: str(part.rows_total),
    }
    if part.next_token is not None:
        headers[EXPORT_NEXT_PART_HEADER] = part.next_token
    else:
        headers[EXPORT_LAST_PART_HEADER] = "true"
    return Response(part.body, media_type=part.media_type, headers=headers)


async def open_snapshot(db: AsyncSession) -> None:
    """End the transaction authentication opened and open a read-only snapshot in its place

    The bank sync worker keeps writing while a part is produced, so without a snapshot one file could
    show a transaction another is missing. The snapshot is opened here, so the row-level security
    identity is stamped on it as on any other transaction. Everything the session loaded is expired, so
    the caller reads what it needs from them first

    Args:
        db: The request's session, which must stay open and untouched while the part is read
    """
    await db.rollback()
    await db.connection(execution_options={"isolation_level": "REPEATABLE READ", "postgresql_readonly": True})


async def compute_fingerprint(db: AsyncSession, user_id: uuid.UUID, counts: list[int], watched: Sequence[Select] = ()) -> str:
    """Return a fingerprint of what an export reads: how many rows each of its files holds and when the user's data last changed

    The time is the last change to the user's data. A bank sync that only moves its status, such as its
    progress, leaves that time alone and never stops an export. A sync also rewrites bank rows without
    changing the ledger, so a file showing such rows is watched by a checksum of every row it holds

    Args:
        db: The session inside the part's snapshot
        user_id: The user exporting
        counts: How many rows each file of the export holds, in the order it lists them
        watched: Queries of files a bank sync rewrites, each summed into a checksum of its rows
    """
    changed_at = await db.scalar(select(UserCacheState.changed_at).where(UserCacheState.user_id == user_id))
    checksums = []
    for query in watched:
        rows = query.order_by(None).subquery("watched")
        checksums.append(str(await db.scalar(select(func.sum(func.hashtext(literal_column("watched::text")))).select_from(rows))))
    return hash_request([counts, changed_at.isoformat() if changed_at is not None else None, checksums])


def require_unchanged(state: ExportState, fingerprint: str) -> None:
    """Stop an export whose data changed since its first part

    Raises:
        HTTPException 409: The fingerprint differs from the one the first part recorded
    """
    if fingerprint != state.fingerprint:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DATA_CHANGED_DETAIL)


def start_state(user_id: uuid.UUID, kind: str, request_hash: str, fingerprint: str) -> ExportState:
    """Return the state of an export whose first part is being made now"""
    return ExportState(user_id, kind, request_hash, fingerprint, datetime.now(UTC).replace(microsecond=0))


@functools.cache
def _token_key() -> bytes:
    """Return the key tokens are signed with, derived from the server's own key and resolved once"""
    return hmac.new(resolve_key(generate=False), _TOKEN_KEY_LABEL, hashlib.sha256).digest()


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _entry_to_json(entry: EntryProgress) -> list[int]:
    return [entry.offset, entry.crc, entry.compressed_size, entry.size]


def seal_token(state: ExportState) -> str:
    """Return the token that continues an export, which the next request sends back as it is

    Args:
        state: Where the export stands after the part just made
    """
    archive = None
    if state.archive is not None:
        archive = {
            "w": state.archive.written,
            "f": [_entry_to_json(entry) for entry in state.archive.finished],
            "o": _entry_to_json(state.archive.open_entry) if state.archive.open_entry is not None else None,
        }
    payload = {
        "u": str(state.user_id),
        "k": state.kind,
        "r": state.request_hash,
        "p": state.fingerprint,
        "s": int(state.started_at.timestamp()),
        "i": int(datetime.now(UTC).timestamp()),
        "n": state.file_index,
        "c": state.rows_sent,
        "x": state.part_index + 1,
        "z": archive,
    }
    body = _encode(json.dumps(payload, separators=(",", ":")).encode())
    return f"{body}.{_encode(hmac.new(_token_key(), body.encode(), hashlib.sha256).digest())}"


def open_token(token: str, *, user_id: uuid.UUID, kind: str, request_hash: str) -> ExportState:
    """Return the state a token carries, refusing a token that is not this export's to continue

    Args:
        token: What the browser sent back
        user_id: The user making the request
        kind: What the request exports
        request_hash: A hash of what the request asks for

    Raises:
        HTTPException 410: The token is not one this server issued, is another user's or another export's,
            or has expired, whether its own time or the export's whole time
    """
    stopped = HTTPException(status_code=status.HTTP_410_GONE, detail=EXPORT_STOPPED_DETAIL)
    try:
        body, signature = token.split(".")
        if not hmac.compare_digest(_encode(hmac.new(_token_key(), body.encode(), hashlib.sha256).digest()), signature):
            raise stopped
        payload = json.loads(_decode(body))
        issued_at = datetime.fromtimestamp(payload["i"], UTC)
        started_at = datetime.fromtimestamp(payload["s"], UTC)
        archive = payload["z"]
        state = ExportState(
            user_id=uuid.UUID(payload["u"]),
            kind=payload["k"],
            request_hash=payload["r"],
            fingerprint=payload["p"],
            started_at=started_at,
            file_index=payload["n"],
            rows_sent=payload["c"],
            part_index=payload["x"],
            archive=None
            if archive is None
            else ZipProgress(
                written=archive["w"],
                finished=tuple(EntryProgress(*entry) for entry in archive["f"]),
                open_entry=EntryProgress(*archive["o"]) if archive["o"] is not None else None,
            ),
        )
    except ValueError, KeyError, TypeError:
        raise stopped from None

    now = datetime.now(UTC)
    if (state.user_id, state.kind, state.request_hash) != (user_id, kind, request_hash):
        raise stopped
    if now - issued_at > TOKEN_LIFETIME or now - started_at > EXPORT_LIFETIME:
        raise stopped
    return state
