"""Offline Studio entrypoint; no HTTP, camera, model weights or user media."""
from dataclasses import replace
from fractions import Fraction
from threading import Event
import unittest
from unittest.mock import Mock

from field_service_checks import ServiceChecks, WAIT
from test_field_camera_stream import PixelBytes
from test_mov_timing import make_mov
from studio.live_join import LiveFrame
from engine_lab.source_clock import Stamp


def frame(n, us, source_index=None):
    stamp = Stamp('connection', 0, clock=('pts', 'fixture'), capture_us=us)
    return LiveFrame(n, n / 10, n if source_index is None else source_index, stamp,
                     bytes([n % 256]) * 18)


class Outputs:
    dropped_outputs = 0

    def __init__(self, frames=()):
        self.frames = frames
        self.idle, self.stopped = Event(), Event()

    def __iter__(self):
        yield from self.frames
        self.idle.set()
        if not self.stopped.wait(WAIT):
            raise TimeoutError('Stop did not wake the consumer')

    def stop(self):
        self.stopped.set()


class OwnedPreviewTests(unittest.TestCase):
    boot, shutdown = ServiceChecks.boot, ServiceChecks.shutdown

    def setUp(self):
        self.boot("start_owned_mov_preview")
        import numpy
        numpy.frombuffer, numpy.uint8 = PixelBytes, 'B'
        self.calls = []
        def step(image, t):
            self.calls.append((image, t))
            return image, dict(t=t, person=True, marker=7, cut=dict(start=0, takeoff=0, end=t))
        self.engine.side_effect = lambda: Mock(step=step)

    def start(self, reader, size=(2, 3)):
        return self.svc.start_owned_mov_preview((size, reader), [7])

    def test_playback_repeats_are_preview_only_even_for_a_registered_cut(self):
        packets = []
        def frames():
            # Enough distinct observations for an eligible three-second cut.
            for n in range(31):
                yield frame(n, 10**16 + n * 100_000)
            for n, src in [(31, 30), (32, 31)]:
                yield frame(n, 10**16 + 3_000_000, src)
                packets.append(self.svc.preview_packet())
        reader = Outputs(frames())
        submit = self.svc._export.submit = Mock(wraps=self.svc._export.submit)
        before = set(self.svc.lib.root.rglob('*'))
        thread = self.start(reader)
        self.assertTrue(reader.idle.wait(WAIT))
        self.assertEqual([t for _, t in self.calls], [Fraction(i, 10) for i in range(31)])
        self.assertEqual([(s, n, t) for _, s, n, t in packets], [(1,32,3.1),(1,33,3.2)])
        self.assertEqual(packets[-1][0], [[[32]*3]*2]*3)
        self.assertNotIn('marker', self.svc.live['row'])
        self.assertNotIn('cut', self.svc.live['row'])
        self.svc.stop_live()
        thread.join(WAIT)
        self.assertFalse(thread.is_alive())
        self.assertIsNone(self.svc.preview())
        self.assertEqual(self.svc.live['saved'], 0)
        self.assertEqual(self.svc.lib.catalog(), [])
        self.assertEqual(set(self.svc.lib.root.rglob('*')), before)
        submit.assert_not_called()
        self.open_camera.assert_not_called()
        self.open_file.assert_not_called()

    def test_a_clock_or_delivery_break_ends_this_session_before_more_evidence(self):
        first = frame(20, 1_000_000)
        next_frame = frame(21, 1_100_000)
        for case, bad, dropped in [
            ('warmup loss', first, 1), ('output hole', frame(22, 1_100_000), 0),
            ('reconnection', replace(next_frame, stamp=replace(next_frame.stamp, source='other')), 0),
            ('clock switch', replace(next_frame, stamp=replace(next_frame.stamp, clock=('pts','other'))), 0),
            ('hidden interruption', replace(next_frame, stamp=replace(next_frame.stamp, epoch=1)), 0),
            ('reported interruption', replace(next_frame, stamp=replace(next_frame.stamp, reason='lost')), 0),
            ('missing timestamp', frame(21, None), 0), ('regression', frame(21, 999_999), 0),
            ('observation gap', frame(21, 1_350_002), 0),
        ]:
            with self.subTest(case=case):
                self.calls.clear()
                reader = Outputs([first, bad] if not dropped else [bad])
                reader.dropped_outputs = dropped
                thread = self.start(reader)
                thread.join(.5)
                try:
                    self.assertFalse(thread.is_alive(), 'continued after ' + case)
                    self.assertEqual(self.svc.live['status'], 'error')
                    self.assertIsNone(self.svc.preview())
                    self.assertEqual([t for _, t in self.calls], [] if dropped else [0])
                    self.assertTrue(reader.stopped.is_set())
                finally:
                    reader.stop()
                    thread.join(WAIT)

    def test_caller_owned_decoder_delivers_rotated_synthetic_mov_then_reaps(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import test_mov_child
        from studio._mov_child import MovDecoderABI
        from studio._owner_service import OwnerService
        from studio.live_reader import open_queued_live

        class Fixture(unittest.TestCase):
            pass
        self.addCleanup(Fixture.doClassCleanups)
        test_mov_child.MovTests.setUpClass.__func__(Fixture)
        owner = OwnerService(MovDecoderABI(Fixture.native))
        self.addCleanup(lambda: self.assertTrue(owner.drain(3)))
        self.addCleanup(owner.shutdown)
        path = Path(self.enterContext(TemporaryDirectory())) / 'synthetic.mov'
        make_mov(path, 'nullsrc=s=32x16:r=30,format=gbrp,geq=b=N:g=Y:r=X,trim=end_frame=63')
        with open_queued_live(path, owner=owner, executable=Fixture.ffmpeg,
                              native=(32,16), rotation=90) as opened:
            thread = self.start(opened[1], opened[0])
            thread.join(WAIT)
            self.assertFalse(thread.is_alive())
        self.assertEqual(self.svc.live['status'], 'stopped', self.svc.live['detail'])
        self.assertEqual(len(self.calls), 1)
        pixels, t = self.calls[0]
        self.assertEqual((len(pixels), len(pixels[0]), pixels[7][3], t), (32,16,[61,12,7],0))
        self.assertEqual(self.svc.lib.catalog(), [])

    def test_stop_wakes_idle_reader_and_next_session_has_fresh_evidence(self):
        for session in (1,2):
            reader = Outputs([frame(20, 1_000_000 * session)])
            thread = self.start(reader)
            self.assertTrue(reader.idle.wait(WAIT))
            self.assertEqual(self.svc.preview_packet()[1:], (session, 1, 2.0))
            with self.assertRaises(RuntimeError):
                self.svc.start_live('unused', 0, False, [])
            self.svc.stop_live()
            thread.join(WAIT)
            self.assertFalse(thread.is_alive())
            self.assertEqual(self.svc.live['status'], 'stopped')
        self.assertEqual([t for _, t in self.calls], [0,0])
        self.assertEqual(self.engine.call_count, 2)
        self.open_camera.assert_not_called()

    def test_loss_during_inference_does_not_publish_the_inflight_preview(self):
        reader = Outputs([frame(20, 123)])
        def step(image, t):
            reader.dropped_outputs = 1
            return image, {}
        self.engine.side_effect = lambda: Mock(step=step)
        thread = self.start(reader)
        try:
            thread.join(1)
            self.assertEqual(self.svc.live['seq'], 0)
            self.assertFalse(thread.is_alive())
            self.assertEqual(self.svc.live['status'], 'error')
        finally:
            reader.stop()
            thread.join(WAIT)

    def test_close_releases_studio_but_not_producer_after_queue_timeout(self):
        from concurrent.futures import ThreadPoolExecutor
        from contextlib import ExitStack
        from studio._live_queue import LiveQueue

        producing, analyzing, release_engine, release_producer = (Event() for _ in range(4))
        def frames():
            yield frame(20, 123)
            producing.set()
            release_producer.wait()
        def step(image, t):
            analyzing.set()
            release_engine.wait()
            return image, {}
        self.engine.side_effect = lambda: Mock(step=step)

        reader = LiveQueue()
        decoder_closed = Event()
        owned = ExitStack()
        owned.callback(decoder_closed.set)
        with reader.running(frames(), owned, lambda: None, None), ThreadPoolExecutor(1) as closer:
            try:
                worker = self.start(reader)
                self.assertTrue(producing.wait(WAIT) and analyzing.wait(WAIT))
                timed_out, original = Event(), []
                real_stop = reader.stop
                def stop():
                    try:
                        real_stop()
                    except TimeoutError as exc:
                        original.append(exc)
                        timed_out.set()
                        raise
                reader.stop = stop
                close_pool = self.svc._export.shutdown
                order = []
                def shutdown_pool(**kw):
                    order.append((worker.is_alive(), self.svc._importer.is_alive(),
                                  self.svc.lib.lockfile.closed))
                    close_pool(**kw)
                self.svc._export.shutdown = shutdown_pool
                result = closer.submit(self.svc.close)
                self.assertTrue(timed_out.wait(2 * WAIT))
                self.assertFalse(self.svc.lib.lockfile.closed)
                release_engine.set()
                self.assertIs(result.exception(2 * WAIT), original[0])
                self.assertTrue(self.svc.lib.lockfile.closed, 'one close must release the library lock')
                self.assertEqual(order, [(False, False, False)])
                with self.assertRaises(RuntimeError):
                    self.svc._export.submit(lambda: None)
                self.assertFalse(decoder_closed.is_set())
                self.closed = True  # The test must not need a second Studio.close().
            finally:
                release_engine.set()
                release_producer.set()
        self.assertTrue(decoder_closed.is_set())

    def test_close_keeps_reader_error_if_library_close_also_reports_an_error(self):
        reader = Outputs()
        worker = self.start(reader)
        self.assertTrue(reader.idle.wait(WAIT))
        original = TimeoutError('reader cleanup pending')
        def stop():
            reader.stopped.set()
            raise original
        reader.stop = stop
        close_lib = self.svc.lib.close
        secondary = OSError('library close failed')
        def close():
            close_lib()
            raise secondary
        self.svc.lib.close = close
        try:
            with self.assertRaises(TimeoutError) as caught:
                self.svc.close()
            self.assertIs(caught.exception, original)
            self.assertIs(caught.exception.__cause__, secondary)
            self.assertFalse(worker.is_alive())
            self.assertTrue(self.svc.lib.lockfile.closed)
            self.closed = True
        finally:
            self.svc.lib.close = close_lib
            reader.stopped.set()
            worker.join(WAIT)
