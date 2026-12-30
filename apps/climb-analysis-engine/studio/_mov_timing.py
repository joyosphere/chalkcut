"""Evidence for a narrow, self-contained QuickTime media timeline, not a camera clock."""
from dataclasses import dataclass
from struct import error as StructError, iter_unpack, unpack, unpack_from


@dataclass(frozen=True)
class MovTiming:
    """Recorded media ticks, not measured exposure or wall-clock time."""

    timescale: int
    first_pts: int
    runs: tuple[tuple[int, int], ...]  # (sample count, duration in ticks)


def _need(ok):
    if not ok:
        raise ValueError("unsupported or inconsistent MOV timing evidence")


def _boxes(data, *allowed):
    """Flat children only. Reject extensions, duplicates, partial and extended sizes."""
    boxes = {}
    while data:
        _need(len(data) >= 8)
        size, kind = unpack_from(">I4s", data)
        _need(8 <= size <= len(data) and kind in allowed and kind not in boxes)
        boxes[kind], data = data[8:size], data[size:]
    return boxes


def _table(data, fmt):
    _need(len(data) >= 8 and data[:4] == bytes(4))
    count, = unpack_from(">I", data, 4)
    _need(0 < count <= 4096 and len(data) == 8 + 4 * len(fmt) * count)
    return list(iter_unpack(">" + fmt, data[8:]))


def _clock(data, size):
    _need(len(data) == size and data[:4] == bytes(4))
    scale, duration = unpack_from(">II", data, 12)
    _need(0 < scale <= 0x7fffffff and duration > 0)
    return scale, duration


def _timeline(moov, payload, end):
    movie = _boxes(moov, b"mvhd", b"trak", b"udta")
    if b"udta" in movie:
        _boxes(movie[b"udta"], b"\xa9swr")
    movie_scale, movie_ticks = _clock(movie[b"mvhd"], 100)
    track = _boxes(movie[b"trak"], b"tkhd", b"edts", b"mdia")
    tkhd = track[b"tkhd"]
    _need(len(tkhd) == 84 and tkhd[:4] == b"\0\0\0\3")
    _need(unpack_from(">I", tkhd, 12)[0] == 1 and unpack_from(">I", tkhd, 20)[0] == movie_ticks)
    media = _boxes(track[b"mdia"], b"mdhd", b"hdlr", b"minf")
    handler = media[b"hdlr"]
    _need(len(handler) >= 24 and handler[:4] == bytes(4))
    _need(handler[4:12] == b"mhlrvide")
    scale, ticks = _clock(media[b"mdhd"], 24)
    # Only an optional empty lead-in followed by the entire media at unit rate.
    edits = _table(_boxes(track[b"edts"], b"elst")[b"elst"], "IiI")
    lead = 0
    if len(edits) == 2:
        lead, start, rate = edits.pop(0)
        _need(start == -1 and rate == 65536)
    _need(edits == [(movie_ticks - lead, 0, 65536)] and lead * scale % movie_scale == 0)
    _need((ticks * movie_scale + scale - 1) // scale == movie_ticks - lead)

    info = _boxes(media[b"minf"], b"vmhd", b"hdlr", b"dinf", b"stbl")
    # One self-contained URL reference; no external data or alternate descriptions.
    ref = _boxes(info[b"dinf"], b"dref")[b"dref"]
    _need(ref == bytes.fromhex("00000000 00000001 0000000c 75726c20 00000001"))
    tables = _boxes(info[b"stbl"], b"stsd", b"stts", b"stsc", b"stsz", b"stco")
    desc = tables[b"stsd"]
    _need(desc[:8] == bytes.fromhex("00000000 00000001"))
    raw = _boxes(desc[8:], b"raw ")[b"raw "]
    _need(len(raw) >= 78 and raw[:8] == bytes(7) + b"\1" and raw[74:78] == b"\0\x18\xff\xff")
    _need(raw[40:42] == b"\0\1")  # Exactly one frame per sample description.
    _boxes(raw[78:], b"fiel", b"pasp")
    width, height = unpack_from(">HH", raw, 24)
    flags, stride, samples = unpack(">III", tables[b"stsz"])
    _need(flags == 0 and width * height * 3 == stride > 0 and 0 < samples <= 1_000_000)
    _need(_table(tables[b"stsc"], "III") == [(1, samples, 1)])
    _need(_table(tables[b"stco"], "I") == [(payload,)] and payload + samples * stride == end)
    # Without composition offsets, cumulative decode durations are presentation times.
    runs = _table(tables[b"stts"], "II")
    _need(all(n and dt for n, dt in runs) and sum(n for n, _ in runs) == samples)
    _need(sum(n * dt for n, dt in runs) == ticks)
    return MovTiming(scale, lead * scale // movie_scale, tuple(runs))


def parse_timeline(moov: bytes, *, payload_start: int, payload_end: int) -> MovTiming:
    """Interpret a moov body against the envelope's absolute, half-open mdat extent.

    The caller must establish that both came from the same finalized input.
    This private metadata calculation cannot identify a file or attest to capture time.
    """
    _need(type(moov) is bytes and len(moov) <= 65536 - 8)
    _need(type(payload_start) is int and type(payload_end) is int and 0 <= payload_start < payload_end)
    try:
        return _timeline(memoryview(moov), payload_start, payload_end)
    except (KeyError, StructError) as exc:
        raise ValueError("missing or malformed MOV timing table") from exc
