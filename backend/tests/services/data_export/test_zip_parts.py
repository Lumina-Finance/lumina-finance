"""An archive written a part at a time is the archive Python's own streaming writer makes, however it is cut into parts"""

import io
import zipfile

from app.services.data_export.zip_parts import EntryProgress, ZipPartWriter, ZipProgress

NAMES = ["a.csv", "b.csv", "c.csv"]
MOMENT = (2026, 3, 14, 21, 30, 0)
FILES = {
    "a.csv": [b"\xef\xbb\xbfx,y\r\n", b"1,2\r\n" * 5000],
    "b.csv": [b"\xef\xbb\xbfonly,header\r\n"],
    "c.csv": [b"\xef\xbb\xbfp\r\n", ('quote "" é 😀 line\r\n' * 3000).encode()],
}


class _Sink(io.RawIOBase):
    """What the standard library's writer writes to when it can't seek, so it follows each entry with a data descriptor"""

    def __init__(self, position: int = 0) -> None:
        self.data = bytearray()
        self.position = position

    def writable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return False

    def tell(self) -> int:
        return self.position

    def write(self, data) -> int:
        self.data += data
        self.position += len(data)
        return len(data)

    def flush(self) -> None:
        pass


def _standard_library_archive() -> bytes:
    sink = _Sink()
    with zipfile.ZipFile(sink, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in NAMES:
            info = zipfile.ZipInfo(name, date_time=MOMENT)
            info.compress_type = zipfile.ZIP_DEFLATED
            with archive.open(info, "w", force_zip64=True) as entry:
                for chunk in FILES[name]:
                    entry.write(chunk)
    return bytes(sink.data)


def test_one_part_is_byte_for_byte_what_the_standard_library_writes():
    """Every header, descriptor and directory field is the one Python's streaming writer writes, so no reader meets anything new."""
    writer = ZipPartWriter(NAMES, MOMENT, ZipProgress())
    for name in NAMES:
        writer.start_entry()
        for chunk in FILES[name]:
            writer.write(chunk)
        writer.finish_entry()
    writer.finish_archive()

    assert writer.take() == _standard_library_archive()


def test_parts_cut_inside_entries_join_into_one_valid_archive():
    """Each part compresses on its own and the parts joined open, pass the CRC test and hold every file whole."""
    parts = []
    progress = ZipProgress()
    for name in NAMES:
        pieces = []
        for chunk in FILES[name]:
            size = max(1, len(chunk) // 3)
            pieces += [chunk[start : start + size] for start in range(0, len(chunk), size)]
        for index, piece in enumerate(pieces):
            writer = ZipPartWriter(NAMES, MOMENT, progress)
            if index == 0:
                writer.start_entry()
            writer.write(piece)
            if index == len(pieces) - 1:
                writer.finish_entry()
            else:
                writer.pause_entry()
            progress = writer.progress
            parts.append(writer.take())
    closing = ZipPartWriter(NAMES, MOMENT, progress)
    closing.finish_archive()
    parts.append(closing.take())

    archive = zipfile.ZipFile(io.BytesIO(b"".join(parts)))
    assert len(parts) > len(NAMES)
    assert archive.testzip() is None
    assert {name: archive.read(name) for name in NAMES} == {name: b"".join(chunks) for name, chunks in FILES.items()}


def test_a_directory_past_four_gigabytes_is_the_one_the_standard_library_writes():
    """Sizes and offsets past the 32-bit limit are written as ZIP64 fields, with the ZIP64 end records, as Python writes them."""
    offset, compressed_size, size, written = 3_000_000_000, 2_500_000_000, 9_000_000_000, 5_000_000_000
    writer = ZipPartWriter(["x.csv"], MOMENT, ZipProgress(written=written, finished=(EntryProgress(offset, 7, compressed_size, size),)))
    writer.finish_archive()

    archive = zipfile.ZipFile(_Sink(), "w", zipfile.ZIP_DEFLATED)
    info = zipfile.ZipInfo("x.csv", date_time=MOMENT)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.flag_bits = 0x08
    info.create_version = info.extract_version = 45
    info.external_attr = 0o600 << 16
    info.header_offset = offset
    info.CRC = 7
    info.compress_size = compressed_size
    info.file_size = size
    archive.filelist.append(info)
    archive.start_dir = written
    sink = _Sink(written)
    archive.fp = sink

    # The standard library has no public way to write a directory for entries it never wrote
    archive._didModify = True
    archive._write_end_record()
    archive._didModify = False

    assert writer.take() == bytes(sink.data)
