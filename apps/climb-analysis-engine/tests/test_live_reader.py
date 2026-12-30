"""Disposable synthetic media and OS pipes; never enumerate devices or start the studio."""
from contextlib import chdir, contextmanager
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

import test_mov_timing as fixtures
from studio.live_reader import open_live

from studio._mov_child import MovDecoderABI, open_mov_child
from studio._owner_service import OwnerService
import test_mov_child as child_fixture
from test_mov_launcher_matrix import WITNESS


class LiveReaderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.MovTimingTests.setUpClass()
        cls.mov, cls.small = fixtures.MovTimingTests.mov, fixtures.MovTimingTests.small

        child_fixture.MovTests.setUpClass.__func__(cls)
        cls.witness = cls.tmp / "witness"
        subprocess.run(["cc", "-x", "c", "-", "-o", cls.witness], input=WITNESS.encode(), check=True)

    def setUp(self):
        fixtures.MovTimingTests.setUp(self)
        self.owner = OwnerService(MovDecoderABI(self.native))
        self.addCleanup(lambda: self.assertTrue(self.owner.drain(3)))
        self.addCleanup(self.owner.shutdown)

    def launch(self, rewrite):
        @contextmanager
        def observe(owner, executable, fd, build):
            exe, args = rewrite(executable, build)
            with open_mov_child(owner, exe, fd, args) as (self.job, self.pipes):
                yield self.job, self.pipes
        return patch("studio.live_reader.open_mov_child", side_effect=observe)

    def read(self, path=None, **kw):
        return open_live(path or self.path, owner=self.owner, executable=self.ffmpeg, **(dict(native=(32, 16), rotation=90) | kw))

    def test_one_child_rotates_bgr_but_keeps_the_input_clock(self):
        link = self.path.with_suffix(".link")
        link.symlink_to(self.path)
        bits = self.path.with_suffix(".bits")
        def witness(exe, build):
            link.unlink()  # Decoder cannot reopen the supplied path.
            return self.witness, lambda fd: [str(bits), exe, *build(fd)]
        with patch.dict(os.environ, P4_SENTINEL="synthetic"), self.launch(witness) as spawn:
            with self.read(link) as (size, frames):
                rows = list(frames)
            self.assertEqual(bits.read_bytes(), b"\x00", "one decoder, no inherited marker")
        repeated = [f for f in rows if f.source_index == 69]
        self.assertEqual([f.output_index for f in repeated], list(range(23, 58)))
        self.assertEqual([f.output_index for f in rows], list(range(20, 76)))
        self.assertEqual(size, (16, 32))
        self.assertEqual(spawn.call_count, 1)
        self.assertEqual([f.source_index for f in rows if f.output_index in (20, 21, 22, 58, 65, 66)],
                         [61, 64, 67, 70, 90, 91])
        self.assertTrue(all(f.stamp is repeated[0].stamp for f in repeated))
        st = self.path.stat()
        origin = f"mov-media:{st.st_dev}:{st.st_ino}:{st.st_mtime_ns}:{st.st_ctime_ns}:{st.st_size}:v:0"
        for f in rows:
            n = f.source_index
            pts = (330 + n + 105 * (n >= 70) + 3 * (n >= 92)) * 1_000_000 + 1
            pts += {90: 1_499_999, 91: 500_000}.get(n, 0)
            self.assertEqual((f.stamp.pts, f.stamp.timebase, f.stamp.clock, f.stamp.capture_us),
                             (pts, (1, 30_000_000), ("pts", origin), pts // 30))
            self.assertEqual(f.stamp.epoch, int(n >= 70))
            self.assertEqual(f.playback_t, f.output_index / 10)
            # A clockwise turn puts original (x,y) at (15-y,x). Check every channel/pixel.
            self.assertEqual(f.bgr, bytes(c for y in range(32) for x in range(16) for c in (n, 15-x, y)))
        self.assertEqual(next(f for f in rows if f.source_index == 91).stamp.elapsed_us, 0)

    def test_startup_requires_native_size_and_sixty_verified_pts(self):
        for rate, count, native in [(30, 60, (16, 32)), (24, 60, (32, 16)), (30, 59, (32, 16))]:
            self.path.unlink()
            fixtures.make_mov(self.path, f"color=s=32x16:r={rate},trim=end_frame={count}", "-output_ts_offset", "11")
            with self.subTest(rate=rate, count=count), self.read(native=native) as (_, frames):
                with self.assertRaisesRegex(ValueError, "native|cadence|startup"):
                    next(frames)

    def test_verified_delivery_starts_after_warmup_without_resetting_playback(self):
        copy = self.path.with_suffix(".copy")
        copy.write_bytes(self.mov)
        with self.read(copy) as (_, other), self.read() as (_, frames):
            twin = next(other).stamp
            first = next(frames)
            self.assertEqual((first.output_index, first.source_index, first.playback_t), (20, 61, 2.0))
            self.assertEqual(twin.capture_us, first.stamp.capture_us)
            self.assertNotEqual(twin.clock, first.stamp.clock)
            time.sleep(.02)
            self.assertEqual(next(frames).stamp.capture_us, 394_000_000 // 30)

    def child(self, tail):
        def script_args(fd):
            script = ("import os, sys, time\n"
                      f"m={fd}\np=lambda: os.write(1, b'P' * 1536)\n"
                      "log=lambda s: os.write(2, ('[original @ 0] '+s+'\\n').encode())\n"
                      "row=lambda n,v: log(f'n: {n} pts: {v} fmt:gbrp s:32x16 i:P')\n"
                      "log('config in time_base: 1/30000000, frame_rate: 30/1')\n"
                      "for n in range(60): row(n, (330+n)*1000000+1)\n" + tail)
            return ["-IB", "-c", script]
        return self.launch(lambda *_: (str(Path(sys.executable).resolve()), script_args))

    def assert_closed(self):
        self.assertEqual(self.job.wait(0)[0], "reaped")
        self.assertTrue(all(pipe.closed for pipe in self.pipes))

    def test_partial_eof_unmatched_and_failed_child_are_not_clean_eof(self):
        for tail, error in [(r"os.write(1, b'x')", "partial"), (r"os.write(m, b'0 59')", "partial"),
                            (r"os.write(2, b'broken')", "partial"), ("sys.exit(3)", "FFmpeg.*3"),
                            ("os.write(m,b'0 1\\n'); p()", "missing decoder row"),
                            ("pass", "no output"), (r"os.write(m, b'0 59\n')", "unmatched"),
                            ("row(60,'NOPTS'); os.write(m,b'0 60\\n'); p()", "original metadata")]:
            with self.subTest(tail=tail), self.child(tail):
                with self.read() as (_, frames):
                    with self.assertRaisesRegex(ValueError, error):
                        next(frames)
                    self.assertIsNone(next(frames, None))
                self.assert_closed()

    def test_unrelated_pipe_activity_cannot_extend_the_read_deadline(self):
        child = self.child("for _ in range(40): log('heartbeat'); time.sleep(.025)")
        start = time.monotonic()
        with child, self.assertRaises(TimeoutError), self.read(timeout=.2) as (_, frames):
            list(frames)
        self.assertLess(time.monotonic()-start, .9)
        self.assert_closed()

    def test_eof_with_child_still_alive_times_out(self):
        with self.child("os.close(1); os.close(2); os.close(m); time.sleep(2)"):
            with self.assertRaises(TimeoutError), self.read(timeout=.2) as (_, frames):
                next(frames)
            self.assert_closed()

    def test_context_exit_reaps_child_even_after_one_output(self):
        with self.child("os.write(m,b'0 59\\n'); p(); time.sleep(3)"), self.read(timeout=.3) as (_, frames):
            self.assertEqual(next(frames).source_index, 59)
            start = time.monotonic()
        self.assertLess(time.monotonic()-start, .8)
        self.assert_closed()

    def test_oversized_diagnostic_is_rejected_without_waiting_for_eof(self):
        with self.child("os.write(2, b'x' * 131072 + b'\\n'); time.sleep(.2)"):
            with self.assertRaisesRegex(ValueError, "line limit"), self.read() as (_, frames):
                list(frames)

    def test_ffmpeg_cannot_inherit_disk_reporting(self):
        with chdir(self.path.parent), patch.dict(os.environ, FFREPORT="file=report.log:level=32"):
            with self.read() as (_, frames):
                self.assertTrue(list(frames))
            self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_untimed_inputs_never_enter_the_decoder(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=32x16:r=30:d=4",
                        "-c:v", "libx264", "-bf", "0", "-f", "h264", "-y", self.path], check=True, timeout=10)
        raw = bytes(32 * 16 * 3 * 120)
        y4m = b"YUV4MPEG2 W32 H16 F30:1 Ip A1:1 C420jpeg\n" + (b"FRAME\n" + bytes(768)) * 120
        for rate, data in [(None, self.path.read_bytes()), (None, y4m), ("30", raw), ("30000/1001", raw)]:
            self.path.write_bytes(data)
            args = ["-f", "rawvideo", "-s", "32x16", "-pix_fmt", "bgr24", "-framerate", rate] if rate else []
            subprocess.run(["ffmpeg", "-v", "error", *args, "-i", self.path, "-f", "null", "-"], check=True, timeout=10)
            with self.subTest(rate=rate), patch.object(self.owner, "register", wraps=self.owner.register) as spawn:
                with self.assertRaises(ValueError), self.read() as (_, frames):
                    next(frames)
                self.assertEqual(spawn.call_count, 0)

    def test_delta_mismatches_end_iterator_before_delivery(self):
        for delta in (4294487295, 4294487296):
            fixtures.MovTimingTests.table_file(self, [(1, delta), (1, 1)])
            def change(build, fd):
                args = build(fd)
                if delta == 4294487295:  # Below the clip boundary the real decoder is exact; shift only row 1.
                    i = args.index("-vf") + 1
                    args[i] = "setpts=PTS+N," + args[i]
                return args
            with self.subTest(delta=delta), self.launch(lambda exe, build: (exe, lambda fd: change(build, fd))), self.read(native=(4, 2)) as (_, frames):
                with self.assertRaisesRegex(ValueError, "decoder row differs"):
                    next(frames)
                self.assertIsNone(next(frames, None))

    def test_unmatched_pixel_bytes_are_bounded_before_eof(self):
        with self.child("p(); p(); time.sleep(.4)"), patch("studio.live_reader._PIXEL_BUDGET", 2000):
            with self.assertRaisesRegex(ValueError, "pixel byte limit"), self.read() as (_, frames):
                list(frames)

    def test_invalid_limits_never_launch_a_decoder(self):
        for kw in [dict(timeout=float("inf")), dict(timeout=0), dict(native=(-32, -16)),
                   dict(native=(10000, 10000))]:
            with self.subTest(kw=kw), patch.object(self.owner, "register", wraps=self.owner.register) as spawn:
                with self.assertRaises(ValueError), self.read(**kw):
                    pass
                self.assertEqual(spawn.call_count, 0)

    def queued(self, **kw):
        from studio.live_reader import open_queued_live
        return open_queued_live(self.path, owner=self.owner, executable=self.ffmpeg,
                      native=(32, 16), rotation=90, **kw)

    def await_drops(self, queue, count):
        until = time.monotonic() + 3
        while queue.dropped_outputs < count and time.monotonic() < until:
            time.sleep(.005)
        self.assertEqual(queue.dropped_outputs, count)

    def test_slow_consumer_counts_only_evicted_outputs(self):
        sources = []
        for _ in range(2):
            with chdir(self.path.parent), patch.dict(os.environ, FFREPORT="file=report.log:level=32"), self.queued() as (_, queue):
                self.await_drops(queue, 54)
                rows = list(queue)
                self.assertEqual([f.output_index for f in rows], [74, 75])
                self.assertEqual(queue.skipped_originals, 36)  # Between visible selections only.
                self.assertIsNone(queue.device_loss_count)
                self.assertEqual([f.stamp.epoch for f in rows], [1, 1])
                self.assertEqual(rows[0].stamp.source, rows[1].stamp.source)
                sources.append(rows[0].stamp.source)
        self.assertNotEqual(*sources)
        self.assertEqual(self.path.read_bytes(), self.mov)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_external_stop_wakes_waiter_and_reaps_stalled_or_exited_child(self):
        from concurrent.futures import ThreadPoolExecutor, wait
        for tail in ["os.close(m); time.sleep(10)", "os.close(1); os.close(2); os.close(m); time.sleep(10)"]:
            with self.subTest(tail=tail), self.child(tail), self.queued(timeout=8) as (_, queue):
                with ThreadPoolExecutor(1) as pool:
                    waiting = pool.submit(next, queue, None)
                    self.assertFalse(wait([waiting], .08).done)
                    start = time.monotonic()
                    queue.stop()
                    self.assertTrue(waiting in wait([waiting], .5).done)
                    self.assertIsNone(waiting.result())
                    self.assertLess(time.monotonic() - start, 1.)
                    self.assert_closed()
        with self.child("sys.exit(3)"), self.queued() as (_, queue):
            with self.assertRaisesRegex(ValueError, "FFmpeg.*3"):
                next(queue)
            self.assert_closed()

    def test_ordered_loss_keeps_old_stamps_and_survives_marker_eviction(self):
        gate = self.tmp / "loss-gate"
        os.mkfifo(gate)
        self.addCleanup(gate.unlink)
        fd = os.open(gate, os.O_RDWR)
        self.addCleanup(os.close, fd)
        tail = (f"g=os.open({str(gate)!r},os.O_RDONLY)\n"
                "out=lambda n,s: (os.write(m,f'{n} {s}\\n'.encode()),p())\n"
                "out(0,59); out(1,59); out(2,59); os.read(g,1); out(3,59)\n"
                "row(60,390000001); out(4,60); os.read(g,1)\n"
                "for i in range(5,9): row(i+56,(386+i)*1000000+1); out(i,i+56)\n"
                "time.sleep(5)")
        with self.child(tail), self.queued() as (_, queue):
            self.await_drops(queue, 1)  # Both old outputs are already queued.
            first = next(queue)
            mark = queue.interrupt("loss")
            self.assertEqual((mark.reason, mark.epoch), ("loss", 1))
            self.assertIs(next(queue).stamp, first.stamp)
            os.write(fd, b"x")
            stale, fresh = next(queue), next(queue)
            self.assertIs(stale.stamp, first.stamp)
            self.assertEqual((fresh.stamp.source, fresh.stamp.epoch, fresh.stamp.elapsed_us),
                             (first.stamp.source, 1, None))
            queue.interrupt("again")
            os.write(fd, b"x")
            self.await_drops(queue, 3)
            for n in (7, 8):
                f = next(queue)
                self.assertEqual((f.output_index, f.stamp.source, f.stamp.epoch), (n, mark.source, 2))
            with self.assertRaisesRegex(ValueError, "reason"):
                queue.interrupt(" ")
            self.assertIsNone(next(queue, None))
            self.assert_closed()

    def test_stop_does_not_require_pipe_eof(self):
        before = child_fixture.parent_table()
        @contextmanager
        def hold_mapping(owner, exe, fd, build):
            with open_mov_child(owner, exe, fd, build) as (self.job, pipes):
                r, w = os.pipe()
                with os.fdopen(r, "rb", buffering=0) as stalled, os.fdopen(w, "wb"):
                    self.pipes = (*pipes, stalled)
                    yield self.job, (*pipes[:2], stalled)
        with patch("studio.live_reader.open_mov_child", hold_mapping), self.queued(timeout=2) as (_, queue):
            self.assertIsNotNone(self.job.wait(1))
            start = time.monotonic()
            queue.stop()
            self.assertLess(time.monotonic() - start, .8)
            self.assert_closed()
            self.assertEqual(child_fixture.parent_table(), before)

    def test_stop_while_verifying_last_input_for_a_ready_frame(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event, current_thread
        from studio import mov_timing_owner as timing
        from studio.live_join import LiveJoin

        before = child_fixture.parent_table()
        entered, release = Event(), Event()
        checked = 0
        held = []
        frames = []
        marker = self.tmp / "map-and-pixels-ready"
        self.addCleanup(marker.unlink, missing_ok=True)
        identity, drain = timing._identity, LiveJoin._drain

        def observe(join):
            ready = drain(join)
            if join._maps and join._pixels:  # Only the final original is missing.
                marker.touch()
            frames.extend(ready)
            return ready

        def stall(fd):
            nonlocal checked
            if current_thread().name == "verified-live-reader":
                checked += 1
            if checked == 61:
                held.append((fd, current_thread()))
                entered.set()
                self.assertTrue(release.wait(10))
            return identity(fd)

        tail = ("os.write(m,b'0 60\\n'); p()\n"
                f"while not os.path.exists({str(marker)!r}): time.sleep(.005)\n"
                "row(60,390000001); time.sleep(15)")
        with patch.object(LiveJoin, "_drain", observe), patch.object(timing, "_identity", stall), \
                ThreadPoolExecutor(2) as pool, self.child(tail), self.queued(timeout=15) as (_, queue):
            try:
                self.assertTrue(entered.wait(2))
                consumer = pool.submit(next, queue, None)
                start = time.monotonic()
                stop = pool.submit(queue.stop)
                self.assertIsNone(consumer.result(1))
                self.assertEqual(self.job.wait(1)[::2], ("reaped", "reader stopped"))
                with self.assertRaisesRegex(TimeoutError, "reader cleanup pending"):
                    stop.result(max(0, start + 4.8 - time.monotonic()))
                fd, worker = held[0]
                self.assertTrue(worker.is_alive())
                self.assertEqual(os.fstat(fd).st_ino, self.path.stat().st_ino)
                self.assertFalse(any(pipe.closed for pipe in self.pipes))
            finally:
                release.set()
            queue.stop()
            self.assertFalse(worker.is_alive())
            self.assertEqual([f.source_index for f in frames], [60])
            self.assertIsNone(next(queue, None))  # The late verified frame was not published.
            self.assert_closed()
            self.assertEqual(child_fixture.parent_table(), before)
