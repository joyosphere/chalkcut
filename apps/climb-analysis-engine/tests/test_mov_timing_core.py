"""The generated MOV supplies metadata; the validator never receives a file or pixels."""
from pathlib import Path
from struct import pack, pack_into, unpack_from
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio._mov_timing import parse_timeline


def resize_body(data, ancestry, body):
    # These box names are unique along the known synthetic fixture's path.
    pos = data.index(ancestry[-1]) - 4
    old, = unpack_from(">I", data, pos)
    delta = 8 + len(body) - old
    for tag in ancestry:
        i = data.index(tag) - 4
        pack_into(">I", data, i, unpack_from(">I", data, i)[0] + delta)
    data[pos + 8:pos + old] = body


class MovTimingCoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        graph = ("nullsrc=s=32x16:r=30,format=gbrp,geq=b=N:g=Y:r=X,trim=end_frame=120,"
                 "settb=1/30000000,setpts='(330+N+105*gte(N,70)+3*gte(N,92))*1000000+1"
                 "+1499999*eq(N,90)+500000*eq(N,91)'")
        with TemporaryDirectory() as d:
            path = Path(d) / "synthetic"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", graph, "-copyts",
                            "-enc_time_base", "1/30000000", "-fps_mode", "passthrough", "-c:v", "rawvideo",
                            "-pix_fmt", "rgb24", "-movie_timescale", "30000000", "-f", "mov", path],
                           check=True, timeout=10)
            data = path.read_bytes()
        cls.start = data.index(b"mdat") + 4
        cls.end = data.index(b"moov") - 4
        cls.body = data[cls.end + 8:]

    def parse(self, body, end=None):
        return parse_timeline(bytes(body), payload_start=self.start, payload_end=self.end if end is None else end)

    def test_exact_irregular_recorded_timeline(self):
        timeline = self.parse(self.body)
        self.assertEqual(timeline.timescale, 30_000_000)
        pts = timeline.first_pts
        recorded = []
        for n, delta in timeline.runs:
            for _ in range(n):
                recorded.append(pts)
                pts += delta
        expected = [(330 + i + 105 * (i >= 70) + 3 * (i >= 92)) * 1_000_000
                    + 1 + 1_499_999 * (i == 90) + 500_000 * (i == 91) for i in range(120)]
        self.assertEqual(recorded, expected)

    def test_refuses_inconsistent_tables(self):
        for tag, offset, word in [(b"mdhd", 16, 0), (b"mvhd", 16, 0), (b"stts", 8, 8192),
                                  (b"stts", 12, 0), (b"stts", 16, 0), (b"stco", 12, 0),
                                  (b"stsz", 12, 99999999), (b"stsc", 16, 1), (b"elst", 16, 0),
                                  (b"elst", 20, 0), (b"elst", 24, 1), (b"raw ", 44, 2 << 16),
                                  (b"tkhd", 16, 0), (b"dref", 20, 0), (b"hdlr", 12, 0), (b"stsd", 24, 2)]:
            with self.subTest(tag=tag, offset=offset), self.assertRaises(ValueError):
                bad = bytearray(self.body)
                pack_into(">I", bad, bad.index(tag) + offset, word)
                self.parse(bad)
        for bad in (self.body[:-1], self.body.replace(b"stts", b"ctts", 1), self.body + self.body):
            with self.subTest(size=len(bad)), self.assertRaises(ValueError):
                self.parse(bad)
        with self.assertRaises(ValueError):
            self.parse(self.body, self.end - 1)

    def test_invalid_core_arguments(self):
        for body, start, end in [(bytearray(self.body), self.start, self.end),
                                 (self.body, float(self.start), self.end), (self.body, self.start, float(self.end))]:
            with self.subTest(types=(type(body), type(start), type(end))), self.assertRaises(ValueError):
                parse_timeline(body, payload_start=start, payload_end=end)

    def test_missing_and_short_required_fields(self):
        size, = unpack_from(">I", self.body)  # The generated movie starts with mvhd.
        with self.assertRaises(ValueError):
            self.parse(self.body[size:])
        body = bytearray(self.body)
        resize_body(body, [b"trak", b"mdia", b"minf", b"stbl", b"stsz"], bytes(11))
        with self.assertRaises(ValueError):
            self.parse(body)

    def test_metadata_bound(self):
        for size in (65528, 65529):  # The outer moov header takes another 8 bytes.
            body = bytearray(self.body)
            pos = body.index(b"\xa9swr") + 4
            resize_body(body, [b"udta", b"\xa9swr"], body[pos:] + bytes(size - len(body)))
            self.assertEqual(len(body), size)
            if size == 65528:
                self.assertEqual(self.parse(body).first_pts, 330000001)
            else:
                with self.assertRaises(ValueError):
                    self.parse(body)

    def table_case(self, runs, *, movie=30_000_000, media=30_000_000):
        # Rebuild the edit, track and movie durations as well as the chunk extent.
        samples = sum(n for n, _ in runs)
        ticks = sum(n * dt for n, dt in runs)
        lead = 20
        active = (ticks * movie + media - 1) // media
        body = bytearray(self.body)
        for tag, offset, value in [(b"stsz", 12, samples), (b"stsc", 16, samples),
                                   (b"mdhd", 16, media), (b"mvhd", 16, movie), (b"elst", 12, lead),
                                   (b"mdhd", 20, ticks), (b"elst", 24, active),
                                   (b"mvhd", 20, lead + active), (b"tkhd", 24, lead + active)]:
            pack_into(">I", body, body.index(tag) + offset, value)
        stts = pack(">II", 0, len(runs)) + b"".join(pack(">II", *r) for r in runs)
        resize_body(body, [b"trak", b"mdia", b"minf", b"stbl", b"stts"], stts)
        return self.parse(body, self.start + samples * 32 * 16 * 3)

    def test_timing_run_limit(self):
        runs = [(1, 1 + i % 2) for i in range(4096)]
        self.assertEqual(self.table_case(runs).runs, tuple(runs))
        with self.assertRaises(ValueError):
            self.table_case(runs + [(1, 1)])

    def test_sample_count_limit(self):
        self.assertEqual(self.table_case([(1_000_000, 1)]).runs, ((1_000_000, 1),))
        with self.assertRaises(ValueError):
            self.table_case([(1_000_001, 1)])

    def test_clock_range(self):
        for scale in (1, 0x7fffffff):
            with self.subTest(scale=scale):
                t = self.table_case([(2, 1)], movie=scale, media=scale)
                self.assertEqual((t.timescale, t.first_pts, t.runs), (scale, 20, ((2, 1),)))
        for movie, media, expected in [(2, 1, 10), (1, 2, 40)]:
            self.assertEqual(self.table_case([(2, 1)], movie=movie, media=media).first_pts, expected)
        for movie, media in [(0x80000000, 0x40000000), (0x40000000, 0x80000000)]:
            with self.subTest(movie=movie, media=media), self.assertRaises(ValueError):
                self.table_case([(2, 1)], movie=movie, media=media)

    def test_video_handler_fixed_header(self):
        pos = self.body.index(b"hdlr") + 4
        fixed = self.body[pos:pos + 24]
        for size, flags in [(24, 0), (23, 0), (24, 1 << 24), (24, 1)]:
            with self.subTest(size=size, version_flags=flags):
                body = bytearray(self.body)
                resize_body(body, [b"trak", b"mdia", b"hdlr"], pack(">I", flags) + fixed[4:size])
                if size == 24 and flags == 0:
                    self.assertEqual(self.parse(body).first_pts, 330000001)
                else:
                    with self.assertRaises(ValueError):
                        self.parse(body)
