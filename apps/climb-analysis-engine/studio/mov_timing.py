"""Read the recorded timeline of a finalized QuickTime file, not a capture clock."""
import os
import stat
from struct import unpack

from ._mov_timing import MovTiming, _need, parse_timeline


def read_mov_timing(fd: int) -> MovTiming:
    """Borrow the caller's regular FD; the file must remain unchanged during the read."""
    _need(type(fd) is int and fd >= 0)
    info = os.fstat(fd)
    _need(stat.S_ISREG(info.st_mode))

    def read(offset, count):
        data = os.pread(fd, count, offset)
        _need(len(data) == count)
        return data

    def box_end(offset, expected):
        _need(offset + 8 <= info.st_size)
        size, tag = unpack(">I4s", read(offset, 8))
        _need(tag == expected and 8 <= size <= info.st_size - offset)
        return offset + size

    wide = box_end(0, b"ftyp")
    _need(wide == 20 and read(8, 12) == b"qt  \0\0\2\0qt  ")
    mdat = box_end(wide, b"wide")
    _need(mdat == wide + 8)
    moov = box_end(mdat, b"mdat")  # Skip the entire media payload.
    end = box_end(moov, b"moov")
    _need(end == info.st_size and end - moov <= 65536)
    body = read(moov + 8, end - moov - 8)
    return parse_timeline(body, payload_start=mdat + 8, payload_end=moov)
