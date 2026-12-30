from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO
from pathlib import Path
from struct import pack
import sys
from types import ModuleType
import unittest
from unittest.mock import patch


MEDIA = Path(__file__).resolve().parents[1] / "studio" / "media.py"


def box(kind, body):
    return pack(">I4s", 8 + len(body), kind) + body


def full_box(kind, version_flags, body):
    return box(kind, pack(">I", version_flags) + body)


INIT = box(b"ftyp", b"isom") + box(b"moov", b"")


def fragment(second, *, wide_clock=False):
    """One second at 30,000 ticks/s, with default or explicit sample durations."""
    ticks = second * 30_000
    if wide_clock:
        tfhd = full_box(b"tfhd", 0, pack(">I", 1))
        tfdt = full_box(b"tfdt", 1 << 24, pack(">Q", ticks))
        # Each sample has its own duration and size.
        trun = full_box(b"trun", 0x300, pack(">5I", 2, 10_000, 1, 20_000, 1))
    else:
        tfhd = full_box(b"tfhd", 8, pack(">2I", 1, 15_000))
        tfdt = full_box(b"tfdt", 0, pack(">I", ticks))
        trun = full_box(b"trun", 0, pack(">I", 2))
    return box(b"moof", box(b"traf", tfhd + tfdt + trun)) + box(b"mdat", b"ab")


def load_media():
    spec = spec_from_file_location("studio.media", MEDIA)
    media = module_from_spec(spec)
    # No pixels, external codec, or device access is needed for fragment bytes.
    with patch.dict(sys.modules, {"numpy": ModuleType("numpy")}):
        spec.loader.exec_module(media)
    return media


class FieldMediaRingTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()

    def ring(self, **limits):
        ring_type = getattr(self.media, "_MemoryRing", None)
        self.assertIsNotNone(ring_type, "the sealed in-memory fragment ring is not restored")
        return ring_type(**limits)

    def test_ingest_uses_decode_clock_and_half_open_overlap(self):
        ring = self.ring()
        # Adjacent decode intervals straddle the 32-bit tick limit.
        start = 143_165
        first = fragment(start)
        second = fragment(start + 1, wide_clock=True)
        ring.ingest(BytesIO(INIT + first + second), lambda: False)

        a = (start, start + 1, first)
        b = (start + 1, start + 2, second)
        self.assertEqual(ring.snapshot(start, start + 1), (INIT, [a]))
        self.assertEqual(ring.snapshot(start + 1, start + 2), (INIT, [b]))
        self.assertEqual(ring.snapshot(start + .5, start + 1.5), (INIT, [a, b]))

    def test_incomplete_tail_returns_none_without_yielding_a_partial_snapshot(self):
        ring = self.ring()
        first, tail = fragment(0), fragment(1)
        # An entire GOP header has arrived but its media box has not.
        ring.ingest(BytesIO(INIT + first + tail[:-10]), lambda: False)

        self.assertIsNone(ring.snapshot(0, 2))
        self.assertEqual(ring.snapshot(0, 1), (INIT, [(0, 1, first)]))

    def test_gap_is_refused_when_the_tail_is_present(self):
        ring = self.ring()
        first, last = fragment(0), fragment(2)
        ring.ingest(BytesIO(INIT + first + last), lambda: False)

        with self.assertRaisesRegex(self.media.MediaError, "evicted or has a gap"):
            ring.snapshot(0, 3)
        self.assertEqual(ring.snapshot(2, 3), (INIT, [(2, 3, last)]))

    def test_byte_budget_evicts_the_oldest_fragment_and_refuses_lost_start(self):
        first, second, third = (fragment(i) for i in range(3))
        ring = self.ring(max_bytes=len(first + second))
        ring.ingest(BytesIO(INIT + first + second), lambda: False)
        self.assertEqual(ring.snapshot(0, 2), (INIT, [(0, 1, first), (1, 2, second)]))

        ring.append(2, 3, third)
        self.assertEqual(ring.snapshot(1, 3), (INIT, [(1, 2, second), (2, 3, third)]))
        with self.assertRaisesRegex(self.media.MediaError, "evicted or has a gap"):
            ring.snapshot(0, 3)

    def test_time_budget_evicts_at_the_decode_window_boundary(self):
        first, second, third = (fragment(i) for i in range(3))
        ring = self.ring(seconds=2)
        ring.ingest(BytesIO(INIT + first + second), lambda: False)
        self.assertEqual(ring.snapshot(0, 2), (INIT, [(0, 1, first), (1, 2, second)]))

        ring.append(2, 3, third)
        self.assertEqual(ring.snapshot(1, 3), (INIT, [(1, 2, second), (2, 3, third)]))
        with self.assertRaisesRegex(self.media.MediaError, "evicted or has a gap"):
            ring.snapshot(0, 3)

    def test_single_gop_over_the_byte_budget_is_refused(self):
        first = fragment(0)
        ring = self.ring(max_bytes=len(first) - 1)

        with self.assertRaisesRegex(self.media.MediaError, "exceeds RAM ring budget"):
            ring.ingest(BytesIO(INIT + first), lambda: False)
        self.assertIsNone(ring.snapshot(0, 1))

    def test_pinned_snapshot_survives_eviction_and_clear(self):
        first, second = fragment(0), fragment(1)
        ring = self.ring(max_bytes=len(first))
        ring.ingest(BytesIO(INIT + first), lambda: False)
        pinned = ring.snapshot(0, 1)
        ring.append(1, 2, second)
        self.assertIsNone(ring.snapshot(0, 1))

        ring.clear()
        self.assertIsNone(ring.snapshot(1, 2))
        self.assertEqual(pinned, (INIT, [(0, 1, first)]))
        ring.append(0, 1, first)
        self.assertEqual(ring.snapshot(0, 1), (b"", [(0, 1, first)]))

    def test_ingest_refuses_a_malformed_nested_box_or_unreliable_clock(self):
        ring = self.ring()
        cases = [
            (box(b"traf", b"x"), "Incomplete MP4 box"),
            (box(b"traf", pack(">I4s", 100, b"tfdt")), "Invalid MP4 box size"),
            (box(b"traf", b""), "no reliable source timestamps"),
        ]
        for traf, error in cases:
            with self.subTest(error=error), self.assertRaisesRegex(self.media.MediaError, error):
                ring.ingest(BytesIO(INIT + box(b"moof", traf) + box(b"mdat", b"ab")), lambda: False)
        self.assertIsNone(ring.snapshot(0, 1))
