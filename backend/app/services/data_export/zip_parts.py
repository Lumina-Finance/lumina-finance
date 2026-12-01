"""A ZIP archive written a part at a time, each part a separate response

The archive is written as Python's own streaming writer writes one with ZIP64 forced on: a local header
for each entry that leaves its sizes to a data descriptor, the entry's raw deflate data, the descriptor,
and at the end the central directory. A part is a stretch of that byte stream, so the parts joined in
order are one archive. What a later part needs from the earlier ones, the running CRC-32 and sizes of the
entry being written and the sizes and offset of each finished entry, travels in its token as a ZipProgress

Every part compresses with a compressor of its own. A part that stops inside an entry ends it with a sync
flush, which leaves the data on a byte boundary with the entry still open, and the part that writes an
entry's last rows ends it with a final block. Segments from independent compressors joined this way are
one valid deflate stream, since no segment refers back to bytes of an earlier one
"""

import struct
import zlib
from collections.abc import Sequence
from dataclasses import dataclass

# What Python's zipfile writes for the same archive, so a reader sees nothing it does not already read
# from it. Sizes and offsets past this limit are written as ZIP64 fields in the directory, as it does
ZIP64_LIMIT = (1 << 31) - 1
ZIP_FILECOUNT_LIMIT = (1 << 16) - 1
ZIP64_VERSION = 45
UNIX = 3
DEFLATED = 8
HAS_DATA_DESCRIPTOR = 0x08
OWNER_READ_WRITE = 0o600 << 16
UNKNOWN_SIZE = 0xFFFFFFFF
LOCAL_HEADER = struct.Struct("<4s2B4HL2L2H")
DATA_DESCRIPTOR = struct.Struct("<LLQQ")
DATA_DESCRIPTOR_SIGNATURE = 0x08074B50
CENTRAL_ENTRY = struct.Struct("<4s4B4HL2L5H2L")
END_RECORD = struct.Struct("<4s4H2LH")
ZIP64_END_RECORD = struct.Struct("<4sQ2H2L4Q")
ZIP64_END_LOCATOR = struct.Struct("<4sLQL")


@dataclass(frozen=True)
class EntryProgress:
    """Where one entry stands: its header's offset in the archive and what has gone into it so far"""

    offset: int
    crc: int
    compressed_size: int
    size: int


@dataclass(frozen=True)
class ZipProgress:
    """What the next part needs to carry on an archive

    Attributes:
        written: How many bytes of the archive earlier parts hold
        finished: Each finished entry, in order
        open_entry: The entry some part stopped inside, or None when the next part starts a new entry
    """

    written: int = 0
    finished: tuple[EntryProgress, ...] = ()
    open_entry: EntryProgress | None = None


def _dos_date_time(date_time: tuple[int, int, int, int, int, int]) -> tuple[int, int]:
    """Return the date and time fields a ZIP entry carries, which count seconds in twos"""
    year, month, day, hour, minute, second = date_time
    return (year - 1980) << 9 | month << 5 | day, hour << 11 | minute << 5 | second // 2


def _new_compressor() -> zlib._Compress:
    """Return a raw deflate compressor, as a ZIP entry holds"""
    return zlib.compressobj(zlib.Z_DEFAULT_COMPRESSION, zlib.DEFLATED, -15)


class ZipPartWriter:
    """Writes one part of an archive from where the earlier parts stopped, and hands over its bytes with take

    Call start_entry for an entry the part begins, write for its data, and then finish_entry, or
    pause_entry when the part ends inside the entry. A part that carries on an entry the last part paused
    starts with write. The last part ends with finish_archive
    """

    def __init__(self, names: Sequence[str], date_time: tuple[int, int, int, int, int, int], progress: ZipProgress) -> None:
        """Start a part

        Args:
            names: The names of every entry of the archive, in order
            date_time: The year, month, day, hour, minute and second every entry carries
            progress: Where the earlier parts stopped, ZipProgress() for the first part
        """
        self._names = names
        self._date_time = date_time
        self._written = progress.written
        self._finished = list(progress.finished)
        self._open = progress.open_entry
        self._compressor = _new_compressor() if progress.open_entry is not None else None
        self._pending = bytearray()

    @property
    def progress(self) -> ZipProgress:
        """Where the archive stands now, for the part after this one"""
        return ZipProgress(written=self._written, finished=tuple(self._finished), open_entry=self._open)

    def take(self) -> bytes:
        """Return the bytes written since the last call"""
        pending = bytes(self._pending)
        self._pending.clear()
        return pending

    def start_entry(self) -> None:
        """Begin the next entry with its local header"""
        name = self._names[len(self._finished)].encode("ascii")
        dos_date, dos_time = _dos_date_time(self._date_time)

        # The sizes are left to the data descriptor, and the extra field leaves room for them as ZIP64 sizes
        extra = struct.pack("<HHQQ", 1, 16, 0, 0)
        header = LOCAL_HEADER.pack(
            b"PK\x03\x04",
            ZIP64_VERSION,
            0,
            HAS_DATA_DESCRIPTOR,
            DEFLATED,
            dos_time,
            dos_date,
            0,
            UNKNOWN_SIZE,
            UNKNOWN_SIZE,
            len(name),
            len(extra),
        )
        self._open = EntryProgress(offset=self._written, crc=0, compressed_size=0, size=0)
        self._compressor = _new_compressor()
        self._append(header + name + extra)

    def write(self, data: bytes) -> None:
        """Add data to the open entry, whose compressed bytes may come out only with a later call"""
        entry, compressor = self._open_entry()
        compressed = compressor.compress(data)
        self._open = EntryProgress(entry.offset, zlib.crc32(data, entry.crc), entry.compressed_size + len(compressed), entry.size + len(data))
        self._append(compressed)

    def pause_entry(self) -> None:
        """End the part inside the open entry, with what the compressor holds back"""
        self._flush(zlib.Z_SYNC_FLUSH)

    def finish_entry(self) -> None:
        """End the open entry with its last block and its data descriptor"""
        self._flush(zlib.Z_FINISH)
        entry, _ = self._open_entry()
        self._append(DATA_DESCRIPTOR.pack(DATA_DESCRIPTOR_SIGNATURE, entry.crc, entry.compressed_size, entry.size))
        self._finished.append(entry)
        self._open = None
        self._compressor = None

    def finish_archive(self) -> None:
        """Write the central directory and the end records, once every entry is finished"""
        dos_date, dos_time = _dos_date_time(self._date_time)
        directory = bytearray()
        for name, entry in zip(self._names, self._finished, strict=True):
            encoded = name.encode("ascii")
            size, compressed_size, offset = entry.size, entry.compressed_size, entry.offset
            zip64_fields = []
            if size > ZIP64_LIMIT or compressed_size > ZIP64_LIMIT:
                zip64_fields += [size, compressed_size]
                size = compressed_size = UNKNOWN_SIZE
            if offset > ZIP64_LIMIT:
                zip64_fields.append(offset)
                offset = UNKNOWN_SIZE
            extra = struct.pack("<HH" + "Q" * len(zip64_fields), 1, 8 * len(zip64_fields), *zip64_fields) if zip64_fields else b""
            directory += CENTRAL_ENTRY.pack(
                b"PK\x01\x02",
                ZIP64_VERSION,
                UNIX,
                ZIP64_VERSION,
                0,
                HAS_DATA_DESCRIPTOR,
                DEFLATED,
                dos_time,
                dos_date,
                entry.crc,
                compressed_size,
                size,
                len(encoded),
                len(extra),
                0,
                0,
                0,
                OWNER_READ_WRITE,
                offset,
            )
            directory += encoded + extra

        directory_offset = self._written
        count, directory_size = len(self._finished), len(directory)
        if count > ZIP_FILECOUNT_LIMIT or directory_offset > ZIP64_LIMIT or directory_size > ZIP64_LIMIT:
            directory += ZIP64_END_RECORD.pack(
                b"PK\x06\x06", 44, ZIP64_VERSION, ZIP64_VERSION, 0, 0, count, count, directory_size, directory_offset
            )
            directory += ZIP64_END_LOCATOR.pack(b"PK\x06\x07", 0, directory_offset + directory_size, 1)
            count, directory_size, directory_offset = min(count, 0xFFFF), min(directory_size, UNKNOWN_SIZE), min(directory_offset, UNKNOWN_SIZE)
        directory += END_RECORD.pack(b"PK\x05\x06", 0, 0, count, count, directory_size, directory_offset, 0)
        self._append(bytes(directory))

    def _append(self, data: bytes) -> None:
        self._pending += data
        self._written += len(data)

    def _open_entry(self) -> tuple[EntryProgress, zlib._Compress]:
        if self._open is None or self._compressor is None:
            raise RuntimeError("No entry is open")
        return self._open, self._compressor

    def _flush(self, mode: int) -> None:
        entry, compressor = self._open_entry()
        rest = compressor.flush(mode)
        self._open = EntryProgress(entry.offset, entry.crc, entry.compressed_size + len(rest), entry.size)
        self._append(rest)
