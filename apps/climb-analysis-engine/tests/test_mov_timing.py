"""Public descriptor boundary; all media here are disposable synthetic fixtures."""
from contextlib import ExitStack
import os
from pathlib import Path
import stat
from struct import pack, pack_into, unpack_from
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_mov_timing_core import resize_body

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio.mov_timing import read_mov_timing


def make_mov(path, graph, *options):
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", graph, "-c:v", "rawvideo",
                    "-pix_fmt", "rgb24", *options, "-f", "mov", path], check=True, timeout=10)
    return path.read_bytes()


class MovTimingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        graph = ("nullsrc=s=32x16:r=30,format=gbrp,geq=b=N:g=Y:r=X,trim=end_frame=120,"
                 "settb=1/30000000,setpts='(330+N+105*gte(N,70)+3*gte(N,92))*1000000+1"
                 "+1499999*eq(N,90)+500000*eq(N,91)'")
        options = ("-copyts", "-enc_time_base", "1/30000000", "-fps_mode", "passthrough",
                   "-movie_timescale", "30000000")
        with TemporaryDirectory() as d:
            cls.small = make_mov(Path(d) / "small", graph.replace("32x16", "4x2"), *options)
            cls.mov = make_mov(Path(d) / "generated", graph, *options)

    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "no-extension"
        self.path.write_bytes(self.mov)

    def parse(self):
        with self.path.open("rb") as f:
            return read_mov_timing(f.fileno())

    def test_exact_irregular_recorded_timeline(self):
        t = self.parse()
        self.assertEqual(t.timescale, 30_000_000)
        pts, recorded = t.first_pts, []
        for count, delta in t.runs:
            for _ in range(count):
                recorded.append(pts)
                pts += delta
        expected = [(330 + i + 105 * (i >= 70) + 3 * (i >= 92)) * 1_000_000
                    + 1 + 1_499_999 * (i == 90) + 500_000 * (i == 91) for i in range(120)]
        self.assertEqual(recorded, expected)

    def test_untimed_y4m_and_same_raw_bytes_at_two_rates_are_rejected(self):
        raw = bytes(32 * 16 * 3 * 2)
        y4m = b"YUV4MPEG2 W32 H16 F30:1 Ip A1:1 C420jpeg\n" + (b"FRAME\n" + bytes(768)) * 2
        for data, rate, timebase in [(raw, "30", b"1/30"), (raw, "30000/1001", b"1001/30000"),
                                     (y4m, None, b"1/30")]:
            with self.subTest(rate=rate):
                self.path.write_bytes(data)
                args = ["-f", "rawvideo", "-pixel_format", "bgr24", "-video_size", "32x16",
                        "-framerate", rate] if rate else []
                log = subprocess.run(["ffmpeg", *args, "-i", self.path, "-vf", "showinfo", "-f", "null", "-"],
                                     capture_output=True, check=True, timeout=10).stderr
                self.assertIn(b"time_base: " + timebase, log)
                with self.assertRaises(ValueError):
                    self.parse()

    def test_borrowed_descriptor_lifetime_and_offset(self):
        for invalid in (False, True):
            with self.subTest(invalid=invalid), self.path.open("r+b", buffering=0) as f:
                if invalid:
                    f.truncate(len(self.mov) - 1)
                f.seek(17)
                if invalid:
                    with self.assertRaises(ValueError):
                        read_mov_timing(f.fileno())
                else:
                    self.assertEqual(read_mov_timing(f.fileno()).first_pts, 330000001)
                self.assertEqual(f.tell(), 17)
                self.assertEqual(f.read(3), self.mov[17:20])
        fd = os.open(self.path.parent, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        with self.subTest(directory=True), self.assertRaises(ValueError):
            read_mov_timing(fd)
        self.assertTrue(stat.S_ISDIR(os.fstat(fd).st_mode))
        for bad in (True, -1, self.path):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                read_mov_timing(bad)

    def test_standard_nonzero_mov_skips_media_payload(self):
        self.path.unlink()
        data = make_mov(self.path, "color=s=32x16:r=30:d=4", "-output_ts_offset", "11")
        end = data.index(b"moov") - 4
        self.assertEqual(data.index(b"mdat") + 4, 36)
        with self.path.open("rb") as f, ExitStack() as stack:
            self.path.unlink()  # The original path no longer names the open file.
            for api in ("builtins.open", "io.open", "os.open", "os.dup", "os.fdopen", "os.read", "subprocess.Popen"):
                stack.enter_context(patch(api, side_effect=AssertionError(api)))
            reads = stack.enter_context(patch("os.pread", wraps=os.pread))
            t = read_mov_timing(f.fileno())
            self.assertEqual((t.timescale, t.first_pts, t.runs), (15360, 168960, ((120, 512),)))
            expected = [(0, 8), (8, 12), (20, 8), (28, 8), (end, 8), (end + 8, len(data) - end - 8)]
            self.assertEqual([call.args for call in reads.call_args_list],
                             [(f.fileno(), size, pos) for pos, size in expected])
            self.assertLessEqual(sum(call.args[1] for call in reads.call_args_list), 65580)

    def test_each_short_metadata_read_is_rejected(self):
        end = self.mov.index(b"moov") - 4
        pread = os.pread
        for at, omit_udta in [(pos, False) for pos in (0, 8, 20, 28, end, end + 8)] + [(end + 8, True)]:
            with self.subTest(offset=at, omit_udta=omit_udta):
                def short(fd, size, offset):
                    data = pread(fd, size, offset)
                    if offset != at:
                        return data
                    # Dropping all optional udta leaves a valid moov for the pure core.
                    return data[:data.index(b"udta") - 4] if omit_udta else data[:-1]

                with patch("os.pread", side_effect=short) as reads, self.assertRaises(ValueError):
                    self.parse()
                self.assertEqual(reads.call_args.args[2], at)

    def test_strict_outer_boxes(self):
        original = self.mov
        for tag in (b"ftyp", b"wide", b"mdat", b"moov"):
            pos = original.index(tag) - 4
            for size in (0, 1, 4, 7, 65545, len(original) + 1):
                with self.subTest(tag=tag, size=size), self.assertRaises(ValueError):
                    self.path.write_bytes(original[:pos] + pack(">I", size) + original[pos + 4:])
                    self.parse()
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                self.path.write_bytes(original.replace(tag, b"junk", 1))
                self.parse()
        for extra in (b"moof", b"moov", b"mdat", b"x"):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.path.write_bytes(original + (pack(">I4s", 8, extra) if len(extra) == 4 else extra))
                self.parse()
        for tag in (b"ftyp", b"wide"):  # Enlarge just this box and keep the chunk address valid.
            data = bytearray(original)
            pos = data.index(tag) - 4
            size, = unpack_from(">I", data, pos)
            data[pos + size:pos + size] = b"x"
            pack_into(">I", data, pos, size + 1)
            pack_into(">I", data, data.index(b"stco") + 12, 37)
            with self.subTest(extended=tag), self.assertRaises(ValueError):
                self.path.write_bytes(data)
                self.parse()
        self.path.write_bytes(original[:8] + b"isom" + original[12:])
        with self.assertRaises(ValueError):
            self.parse()

    def test_refuses_inconsistent_tables(self):
        for tag, offset, word in [(b"mdhd", 16, 0), (b"mvhd", 16, 0), (b"stts", 8, 8192),
                                  (b"stts", 12, 0), (b"stts", 16, 0), (b"stco", 12, 0),
                                  (b"stsz", 12, 99999999), (b"stsc", 16, 1), (b"elst", 16, 0),
                                  (b"elst", 20, 0), (b"elst", 24, 1), (b"raw ", 44, 2 << 16),
                                  (b"tkhd", 16, 0), (b"dref", 20, 0), (b"hdlr", 12, 0), (b"stsd", 24, 2)]:
            with self.subTest(tag=tag, offset=offset), self.assertRaises(ValueError):
                data = bytearray(self.mov)
                pack_into(">I", data, data.index(tag) + offset, word)
                self.path.write_bytes(data)
                self.parse()
        self.path.write_bytes(self.mov.replace(b"stts", b"ctts", 1))
        with self.assertRaises(ValueError):
            self.parse()

    def test_metadata_limit_before_body_read(self):
        pos = self.mov.index(b"moov") - 4
        for size in (65536, 65537):
            with self.subTest(size=size):
                data = bytearray(self.mov)
                tail = data.index(b"\xa9swr") + 4
                resize_body(data, [b"moov", b"udta", b"\xa9swr"], data[tail:] + bytes(size - len(data) + pos))
                self.path.write_bytes(data)
                if size == 65536:
                    self.assertEqual(self.parse().first_pts, 330000001)
                else:
                    with self.path.open("rb") as f, patch("os.pread", wraps=os.pread) as reads:
                        fd = f.fileno()
                        with self.assertRaises(ValueError):
                            read_mov_timing(fd)
                    self.assertTrue(all(n <= 12 and off + n <= pos + 8 for _, n, off in
                                        (call.args for call in reads.call_args_list)))
                    self.assertEqual([call.args for call in reads.call_args_list],
                                     [(fd, 8, 0), (fd, 12, 8), (fd, 8, 20), (fd, 8, 28), (fd, 8, pos)])

    def table_file(self, runs, movie=30_000_000, media=30_000_000):
        # Coherent durations and sparse 4x2 RGB samples, even for the one-over cases.
        samples = sum(n for n, _ in runs)
        ticks = sum(n * dt for n, dt in runs)
        active = (ticks * movie + media - 1) // media
        header = bytearray(self.small[:self.small.index(b"mdat") + 4])
        moov = bytearray(self.small[self.small.index(b"moov") - 4:])
        for tag, offset, value in [(b"stsz", 12, samples), (b"stsc", 16, samples),
                                   (b"mdhd", 16, media), (b"mvhd", 16, movie), (b"elst", 12, 20),
                                   (b"mdhd", 20, ticks), (b"elst", 24, active),
                                   (b"mvhd", 20, 20 + active), (b"tkhd", 24, 20 + active)]:
            pack_into(">I", moov, moov.index(tag) + offset, value)
        body = pack(">II", 0, len(runs)) + b"".join(pack(">II", *row) for row in runs)
        resize_body(moov, [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stts"], body)
        pack_into(">I", header, len(header) - 8, 8 + samples * 24)
        with self.path.open("wb") as f:
            f.write(header)
            f.seek(samples * 24, os.SEEK_CUR)
            f.write(moov)

    def test_row_and_sample_limits(self):
        for limit in ("rows", "samples"):
            for over in (0, 1):
                with self.subTest(limit=limit, over=over):
                    if limit == "rows":
                        runs = [(1, 1 + i % 2) for i in range(4096 + over)]
                    else:
                        runs = [(1_000_000 + over, 1)]
                    self.table_file(runs)
                    if over:
                        with self.assertRaises(ValueError):
                            self.parse()
                    else:
                        t = self.parse()
                        self.assertEqual((t.first_pts, t.timescale, t.runs), (20, 30_000_000, tuple(runs)))

    def test_clock_range(self):
        for movie, media in [(1, 1), (0x7fffffff, 0x7fffffff), (2, 1), (1, 2),
                             (0x80000000, 0x40000000), (0x40000000, 0x80000000)]:
            with self.subTest(movie=movie, media=media):
                self.table_file([(2, 1)], movie, media)
                if max(movie, media) > 0x7fffffff:
                    with self.assertRaises(ValueError):
                        self.parse()
                else:
                    t = self.parse()
                    self.assertEqual((t.first_pts, t.timescale, t.runs), (20 * media // movie, media, ((2, 1),)))

    def test_video_handler_fixed_header(self):
        pos = self.mov.index(b"hdlr") + 4
        for size, flags in [(24, 0), (23, 0), (12, 0), (24, 1 << 24), (24, 1)]:
            with self.subTest(size=size, flags=flags):
                data = bytearray(self.mov)
                resize_body(data, [b"moov", b"trak", b"mdia", b"hdlr"], pack(">I", flags) + data[pos + 4:pos + size])
                self.path.write_bytes(data)
                if size == 24 and flags == 0:
                    self.assertEqual(self.parse().first_pts, 330000001)
                else:
                    with self.assertRaises(ValueError):
                        self.parse()
