"""Camera queue accounting at the HTTP boundary, without opening a device or socket."""
import gc
from queue import Queue
from threading import Event, Lock, Thread
import unittest
from unittest.mock import Mock
import weakref

from field_service_checks import ServiceChecks, WAIT
import test_field_camera_stream as camera_stream
from test_owned_mov_preview import Outputs


FIELD = "analysis_queue_dropped_outputs"


class CameraQueueStatusTests(unittest.TestCase):
    boot, shutdown = ServiceChecks.boot, ServiceChecks.shutdown
    request, dispatch = ServiceChecks.request, ServiceChecks.dispatch
    upload, wait_for_terminal = ServiceChecks.upload, ServiceChecks.wait_for_terminal

    def setUp(self):
        fixture = camera_stream.FieldCameraStreamTests()
        fixture.setUp()
        self.camera_source = fixture.source
        self.boot("snapshot")

    def status(self):
        return self.request("/api/status")["live"]

    def start(self):
        self.request("/api/live/start", 202, {"device": "0"})

    def join(self):
        self.svc._live_thread.join(WAIT)
        self.assertFalse(self.svc._live_thread.is_alive())

    def exercise_camera(self, at_first, at_end):
        # Drive real CameraSource._read and frames. Release the consumer one output at a time.
        source = self.camera_source()
        source.width, source.height, source.fps = 2, 1, 30
        source.finish_capture, source.close = Mock(), Mock()
        camera_stream.FieldCameraStreamTests.selections(source, 6)
        frames = source.frames
        paused, advance = Queue(), Queue()

        def controlled(stop):
            stream = frames(stop)
            while not stop.is_set():
                paused.put(True)
                advance.get(timeout=WAIT)
                if not stop.is_set():
                    yield next(stream)

        def consume():
            advance.put(True)
            paused.get(timeout=WAIT)

        source.frames = controlled
        self.open_camera.return_value = source
        self.start()
        paused.get(timeout=WAIT)
        n = 0

        def read(size):
            nonlocal n
            if n == 1:
                consume()
                at_first()
            if n == 6:
                self.assertEqual(source.dropped_outputs, 3)
                at_end(consume)
                return b""
            n += 1
            return bytes([n]) * size

        source._process.stdout.read.side_effect = read
        try:
            source._read()
        except BaseException:
            self.svc.stop_live()
            raise
        finally:
            advance.put(True)
        self.join()
        source.close.assert_called_once_with()
        return source

    def assert_sample(self, state, seq, drops):
        live = self.status()
        self.assertEqual((live["session"], live["status"], live["seq"], live["skipped"]),
                         (1, state, seq, 0))
        self.assertEqual(live.get(FIELD), drops)

    def test_same_sequence_reports_current_drops_then_preserves_eof(self):
        def at_end(consume):
            self.assert_sample("running", 1, 3)
            consume()
            self.assert_sample("running", 2, 3)
            consume()

        self.exercise_camera(lambda: self.assert_sample("running", 1, 0), at_end)
        self.assert_sample("error", 3, 3)

    def test_error_retains_evictions_without_an_intervening_status_poll(self):
        def drain(consume):
            consume()
            consume()

        self.exercise_camera(lambda: None, drain)
        self.assert_sample("error", 3, 3)

    def test_stop_retains_evictions_after_last_poll_and_resets_on_restart(self):
        def stop_before_overflow():
            self.request("/api/live/stop", 202, {})
            self.assert_sample("stopping", 1, 0)

        source = self.exercise_camera(stop_before_overflow, lambda consume: None)
        self.assert_sample("stopped", 1, 3)
        source.dropped_outputs = 9  # A terminal poll must not consult the released source.
        self.assert_sample("stopped", 1, 3)
        self.open_camera.assert_called_once()
        released = weakref.ref(source)
        self.open_camera.return_value = None
        del source
        gc.collect()
        self.assertIsNone(released())
        opening, release = Event(), Event()
        self.camera.dropped_outputs = 0

        def open_next(*args, **kwargs):
            opening.set()
            self.assertTrue(release.wait(WAIT))
            return self.camera

        self.open_camera.side_effect = open_next
        self.start()
        try:
            self.assertTrue(opening.wait(WAIT))
            live = self.status()
            self.assertEqual((live["session"], live["status"], live["seq"]), (2, "starting", 0))
            self.assertNotIn(FIELD, live)
        finally:
            release.set()
        self.assertTrue(self.camera.idle.wait(WAIT))
        self.assertEqual(self.status().get(FIELD), 0)

    def test_unsupported_camera_mov_and_import_do_not_report_camera_drops(self):
        self.assertNotIn(FIELD, self.status())
        self.start()
        self.assertTrue(self.camera.idle.wait(WAIT))
        self.assertNotIn(FIELD, self.status())
        self.request("/api/live/stop", 202, {})
        self.join()
        self.assertNotIn(FIELD, self.status())
        self.file.dropped_outputs = 8
        job = self.upload()
        self.assertEqual(job["status"], "done")
        self.assertNotIn(FIELD, job)
        self.assertNotIn(FIELD, self.status())

        # A MOV session must not inherit the preceding camera's terminal count.
        self.camera.idle.clear()
        self.camera.dropped_outputs = 4
        self.start()
        self.assertTrue(self.camera.idle.wait(WAIT))
        self.request("/api/live/stop", 202, {})
        self.join()
        reader = Outputs()
        reader.dropped_outputs = 8
        self.svc.start_owned_mov_preview(((2, 1), reader), [])
        self.assertTrue(reader.idle.wait(WAIT))
        self.assertNotIn(FIELD, self.status())
        self.svc.stop_live()
        self.join()
        self.assertNotIn(FIELD, self.status())

    def test_stop_during_third_eviction_retains_final_producer_count(self):
        self.check_third_eviction(None)

    def test_close_failure_retains_original_error_and_final_producer_count(self):
        self.check_third_eviction(OSError("synthetic capture descriptor close failure"))

    def check_third_eviction(self, close_error):
        s = self.camera_source()
        s.width, s.height, s.fps = 2, 1, 30
        s._mapper = Mock()
        s._logger, s._recorder, s._compressed = Mock(), Mock(), Mock()
        s._compressed.close.side_effect = close_error
        s._process.poll.return_value = 0
        camera_stream.FieldCameraStreamTests.selections(s, 5)
        s._process.stdout.read.side_effect = [b"a" * 6] * 5 + [b""]
        ready, paused, resume, sampled = (Event() for _ in range(4))
        self.addCleanup(resume.set)
        lock = Lock()

        class ObservedLock:
            def __enter__(self):
                if not lock.acquire(False):
                    resume.set()  # Finalization has reached an in-flight queue write.
                    lock.acquire()

            def __exit__(self, *exc):
                lock.release()

        s._queue_write_lock = ObservedLock()
        evict = s._queue.get_nowait

        def paused_evict():
            result = evict()
            if s.dropped_outputs == 2:
                paused.set()
                if not resume.wait(3 * WAIT):
                    raise AssertionError("eviction was not released")
            return result

        def frames(stop):
            ready.set()
            sampled.wait(3 * WAIT)  # Hold the consumer until the stopping poll completes.
            yield from ()

        s.frames, s._queue.get_nowait = frames, paused_evict
        self.open_camera.return_value = s
        self.start()
        self.assertTrue(ready.wait(WAIT))
        s._reader = Thread(target=s._read)
        s._reader.start()
        self.assertTrue(paused.wait(WAIT))
        self.request("/api/live/stop", 202, {})
        self.assertEqual(self.status()["status"], "stopping")
        sampled.set()
        self.join()  # Real finish_capture and close, including the bounded reader join.
        resume.set()  # Without a fence the service has already published its stale count.
        s._reader.join(WAIT)
        self.assertFalse(s._reader.is_alive())
        self.assertEqual(s.dropped_outputs, 3)
        live = self.status()
        self.assertEqual(live["status"], "error" if close_error else "stopped")
        if close_error:
            self.assertEqual(live["detail"], str(close_error))
        self.assertEqual(live.get(FIELD), s.dropped_outputs)
