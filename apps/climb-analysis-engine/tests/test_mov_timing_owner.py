"""Only generated media: compare the child's rows, never a nominal frame rate."""
from contextlib import contextmanager, nullcontext
import errno
import os
import re
from struct import pack, pack_into
import subprocess
import sys
import unittest
from unittest.mock import patch

from test_decoder_fd import run_probe
import test_mov_timing as fixtures
from test_mov_timing_core import resize_body
from studio.mov_timing import read_mov_timing
from studio.mov_timing_owner import open_mov_timing


BASE = (1, 30_000_000)
FIRST = (0, 0, 330000001, BASE)


def decoder_rows(t, prefix=()):
    log = subprocess.run([*prefix, "ffmpeg", "-copyts", *t.inputs, "-map", "0:v:0", "-vf", "showinfo",
                          "-fps_mode", "passthrough", "-f", "null", "-"], pass_fds=t.pass_fds,
                         stdin=subprocess.DEVNULL if prefix else None, capture_output=True, check=True, timeout=10).stderr
    base = tuple(map(int, re.search(rb"config in time_base: (\d+)/(\d+)", log).groups()))
    return [(0, int(i), int(pts), base) for i, pts in re.findall(rb" n:\s*(\d+) pts:\s*(-?\d+) ", log)]


def redirected(path, _slot):
    with open_mov_timing(path) as t:
        probe = ("import os,sys; assert os.path.samefile(int(sys.argv[1]),sys.argv[2]), sys.argv; "
                 "os.execvp(sys.argv[3],sys.argv[3:])")
        rows = decoder_rows(t, (sys.executable, "-c", probe, str(t.pass_fds[0]), path))
        assert len(rows) == 120 and rows[0] == FIRST
        for row in rows:
            t.verify(*row)
        t.finish()


class OwnerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.MovTimingTests.setUpClass()  # Use the parser suite's exact 120-frame fixture.
        cls.mov = fixtures.MovTimingTests.mov

    setUp = fixtures.MovTimingTests.setUp

    @contextmanager
    def expect_release(self):
        real_open, opened = os.open, []

        def track(*args):
            opened.append(real_open(*args))
            return opened[-1]

        try:
            with patch("os.open", side_effect=track), patch("os.close", wraps=os.close) as close:
                yield opened
        finally:
            fd, = opened
            with self.assertRaises(OSError) as closed:
                os.fstat(fd)
                self.addCleanup(os.close, fd)  # Only if still open.
            self.assertEqual(closed.exception.errno, errno.EBADF)
            self.assertEqual([c.args for c in close.call_args_list].count((fd,)), 1)

    def test_rejected_directory_parse_and_read_errors_release_fd(self):
        self.path.write_bytes(b"not a MOV")
        for path in (self.path.parent, self.path):
            with self.subTest(path=path), self.expect_release(), self.assertRaises(ValueError):
                with open_mov_timing(path):
                    self.fail("invalid file admitted")
        self.path.write_bytes(self.mov)
        with self.expect_release(), patch("os.pread", side_effect=OSError(errno.EIO, "read")):
            with self.assertRaises(OSError) as read, open_mov_timing(self.path):
                self.fail("failed read admitted")
            self.assertEqual(read.exception.errno, errno.EIO)

    def test_exit_releases_once_including_early_stop_and_body_exception(self):
        for abort in (False, True):
            with self.subTest(abort=abort), self.expect_release() as opened:
                with self.assertRaises(EOFError) if abort else nullcontext():
                    with patch("os.pread", wraps=os.pread) as reads, open_mov_timing(self.path) as t:
                        self.assertEqual(t.pass_fds, tuple(opened))
                        self.assertEqual({c.args[0] for c in reads.call_args_list}, set(opened))
                        if abort:
                            raise EOFError("consumer stopped")

    def test_replacing_path_still_decodes_and_validates_original_irregular_mov(self):
        link = self.path.with_suffix(".mov")
        other = fixtures.make_mov(link.with_suffix(".other"), "color=s=4x2:r=1:d=1")
        link.symlink_to(self.path)
        with self.expect_release(), open_mov_timing(link) as t:
            link.unlink()
            link.write_bytes(other)
            fd, = t.pass_fds
            rows = decoder_rows(t)
            self.assertEqual(len(rows), 120)
            self.assertEqual(t.inputs, ("-f", "mov", "-i", f"/dev/fd/{fd}"))
            self.assertEqual([rows[i][2] for i in (0, 70, 90, 91)],
                             [330000001, 505000001, 526500000, 526500001])
            s = os.fstat(fd)
            origin = f"mov-media:{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}:{s.st_ctime_ns}:{s.st_size}:v:0"
            self.assertEqual({t.verify(*row) for row in rows}, {origin})
            t.finish()
            self.assertEqual(os.fstat(fd), s)
            with self.assertRaises(ValueError):
                t.finish()
            with self.assertRaises(ValueError):
                t.verify(*FIRST)

    def test_redirected_stdio_preserves_original_rows(self):
        subprocess.run([sys.executable, __file__, self.path], check=True, timeout=45)

    def test_bad_row_invalidates_even_correct_retry(self):
        for idx, value in [(0, 1), (1, 1), (2, 0), (3, (2, 60000000)), (0, False),
                           (3, (1, 1)), (3, (1, 30000000.0)), (0, re.RegexFlag(0)),
                           (1, 0.0), (2, float(FIRST[2])), (3, (True, BASE[1])), (3, list(BASE))]:
            row = list(FIRST)
            row[idx] = value
            with self.subTest(row=row), open_mov_timing(self.path) as t:
                for call in (lambda: t.verify(*row), lambda: t.verify(*FIRST), t.finish):
                    with self.assertRaises(ValueError):
                        call()

    def test_unchanged_inode_required_at_entry_verify_and_finish(self):
        pread = os.pread

        def changed(fd, n, pos):
            os.utime(self.path, ns=(0, 0))
            return pread(fd, n, pos)

        with self.expect_release(), patch("os.pread", side_effect=changed), self.assertRaises(ValueError):
            with open_mov_timing(self.path):
                self.fail("file changed during parse")
        for at in ("verify", "finish"):
            with self.subTest(at=at), open_mov_timing(self.path) as t:
                rows = decoder_rows(t)
                if at == "finish":
                    for row in rows:
                        t.verify(*row)
                os.utime(self.path, ns=(0, self.path.stat().st_mtime_ns + 1_000_000_000))
                with self.assertRaises(ValueError):
                    t.finish() if at == "finish" else t.verify(*FIRST)

    def test_failed_identity_read_invalidates_session_without_closing_fd(self):
        with open_mov_timing(self.path) as t:
            fd, = t.pass_fds
            with patch("os.fstat", side_effect=OSError(errno.EIO, "identity")), self.assertRaises(OSError):
                t.verify(*FIRST)
            os.fstat(fd)
            with self.assertRaises(ValueError):
                t.verify(*FIRST)

    def test_closed_session_cannot_validate_even_if_fd_reused(self):
        with open_mov_timing(self.path) as t:
            fd, = t.pass_fds
        with self.path.open("rb") as reopened:
            self.assertEqual(reopened.fileno(), fd)
            with self.assertRaises(ValueError):
                t.verify(*FIRST)

    def test_missing_and_extra_rows_are_not_clean_eof(self):
        self.path.unlink()
        fixtures.make_mov(self.path, "color=s=32x16:r=30:d=4", "-output_ts_offset", "11")
        for used in (62, 120):
            with self.subTest(used=used), open_mov_timing(self.path) as t:
                for i in range(used):
                    t.verify(0, i, 168960 + 512 * i, (1, 15360))
                if used == 120:
                    with self.assertRaises(ValueError):
                        t.verify(0, used, 168960 + 512 * used, (1, 15360))
                with self.assertRaises(ValueError):
                    t.finish()
                with self.assertRaises(ValueError):
                    t.verify(0, used, 168960 + 512 * used, (1, 15360))

    def test_untimed_inputs_never_yield(self):
        raw = bytes(32 * 16 * 3 * 2)
        y4m = b"YUV4MPEG2 W32 H16 F30:1 Ip A1:1 C420jpeg\n" + (b"FRAME\n" + bytes(768)) * 2
        for data, rate in [(raw, "30"), (raw, "30000/1001"), (y4m, None)]:
            self.path.write_bytes(data)
            args = ["-f", "rawvideo", "-pixel_format", "bgr24", "-video_size", "32x16",
                    "-framerate", rate] if rate else []
            log = subprocess.run(["ffmpeg", *args, "-i", self.path, "-vf", "showinfo", "-f", "null", "-"],
                                 check=True, capture_output=True, timeout=10).stderr
            self.assertIn(b"time_base: " + (b"1001/30000" if rate == "30000/1001" else b"1/30"), log)
            with self.subTest(rate=rate), self.expect_release(), self.assertRaises(ValueError):
                with open_mov_timing(self.path):
                    self.fail("untimed input admitted")

    def test_default_decoder_clipped_delta_rejected_before_delivery(self):
        self.path.unlink()
        data = fixtures.make_mov(self.path, "color=s=4x2:r=30,trim=end_frame=2", "-movie_timescale", "30000000",
                        "-video_track_timescale", "30000000")
        for delta, emitted in [(4294487295, 4294487296), (4294487296, 2)]:
            mov = bytearray(data)
            resize_body(mov, [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stts"],
                        pack(">6I", 0, 2, 1, delta, 1, 1))
            edits = pack(">2I", 0, 2) + pack(">IiI", 1, -1, 65536) + pack(">IiI", delta + 1, 0, 65536)
            resize_body(mov, [b"moov", b"trak", b"edts", b"elst"], edits)
            for tag, offset, duration in [(b"mdhd", 20, delta + 1), (b"mvhd", 20, delta + 2),
                                          (b"tkhd", 24, delta + 2)]:
                pack_into(">I", mov, mov.index(tag) + offset, duration)
            self.path.write_bytes(mov)
            with self.path.open("rb") as f:
                clock = read_mov_timing(f.fileno())
                self.assertEqual((clock.first_pts, clock.timescale, clock.runs),
                                 (1, BASE[1], ((1, delta), (1, 1))))
            with self.subTest(delta=delta), open_mov_timing(self.path) as t:
                rows = decoder_rows(t)
                self.assertEqual(rows, [(0, 0, 1, BASE), (0, 1, emitted, BASE)])
                delivered = []
                clipped = emitted != delta + 1
                with self.assertRaises(ValueError) if clipped else nullcontext():
                    for row in rows:
                        delivered.append(t.verify(*row))
                self.assertEqual(len(delivered), 1 if clipped else 2)
                with self.assertRaises(ValueError) if clipped else nullcontext():
                    t.finish()


if __name__ == "__main__":
    for vacant in ((), (0,), (1,), (2,)):
        run_probe(redirected, sys.argv[1], vacant)
