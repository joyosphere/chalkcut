import signal
from subprocess import TimeoutExpired
from threading import Lock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call

from test_field_media_ring import load_media


TIMEOUT_MESSAGE = "Camera did not finalize within 8 seconds; incomplete intervals are unavailable."


class FieldCameraFinalizeTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()
        self.camera = camera = object.__new__(self.media.CameraSource)
        camera._closed = camera._capture_finished = False
        camera.error = None
        self.trace = trace = Mock()
        self.process = camera._process = trace.process
        self.process.poll.return_value = None
        camera._reader, camera._logger, camera._recorder = trace.reader, trace.logger, trace.recorder
        self.media._terminate = trace.terminate
        camera._compressed = trace.compressed

        camera._mapper = trace.mapper
        self.frames = ["queued analysis frame"]
        camera._queue = SimpleNamespace(mutex=Lock(), queue=trace.frames)
        trace.frames.clear.side_effect = self.clear_queue
        self.clips = self.media._MemoryRing()
        self.clips.init = b"init"
        self.clips.append(0, 1, b"buffered clip")
        camera._ring = trace.ring
        trace.ring.snapshot.side_effect = self.clips.snapshot
        trace.ring.clear.side_effect = self.clear_ring

    def clear_queue(self):
        self.assertTrue(self.camera._queue.mutex.locked(), "capture queue cleared without its mutex")
        self.frames.clear()

    def clear_ring(self):
        self.assertTrue(self.camera._closed, "ring cleared before close marked the source closed")
        self.clips.clear()

    def invoke(self, name):
        method = getattr(self.camera, name, None)
        self.assertTrue(callable(method), f"camera does not implement {name}")
        method()

    def assert_cleanup_after(self, *process_calls):
        self.assertEqual(self.trace.mock_calls, [
            *process_calls,
            call.reader.join(timeout=3), call.logger.join(timeout=3), call.mapper.join(timeout=3), call.recorder.join(timeout=3),
            call.terminate(self.process), call.compressed.close(), call.frames.clear(),
        ])
        self.assertEqual(self.frames, [])
        self.assertFalse(self.camera._queue.mutex.locked())

    def test_running_capture_marks_finished_before_signal_and_stops_only_once(self):
        def on_signal(sig):
            self.assertTrue(self.camera._capture_finished, "finish flag not set before SIGINT")
            self.assertFalse(self.camera._closed, "finish must not close pending exports")

        self.process.send_signal.side_effect = on_signal
        self.invoke("finish_capture")
        self.invoke("finish_capture")
        self.assert_cleanup_after(call.process.poll(), call.process.send_signal(signal.SIGINT),
                                  call.process.wait(timeout=8))
        self.assertIsNone(self.camera.error)

    def test_exited_process_is_not_signalled_or_waited_on(self):
        self.process.poll.return_value = 0
        self.invoke("finish_capture")
        self.assert_cleanup_after(call.process.poll())
        self.assertIsNone(self.camera.error)

    def test_timeout_reports_error_before_kill_then_waits_and_cleans_up(self):
        self.process.wait.side_effect = [TimeoutExpired("fake capture", 8), 0]
        self.process.kill.side_effect = lambda: self.assertEqual(self.camera.error, TIMEOUT_MESSAGE)
        self.invoke("finish_capture")
        self.assertEqual(self.camera.error, TIMEOUT_MESSAGE)
        self.assert_cleanup_after(call.process.poll(), call.process.send_signal(signal.SIGINT),
                                  call.process.wait(timeout=8), call.process.kill(), call.process.wait(timeout=3))

    def test_signal_error_propagates_after_cleanup_without_retrying_shutdown(self):
        self.process.send_signal.side_effect = OSError("signal failed")
        with self.assertRaisesRegex(OSError, "signal failed"):
            self.invoke("finish_capture")
        self.invoke("finish_capture")
        self.assert_cleanup_after(call.process.poll(), call.process.send_signal(signal.SIGINT))
        self.assertEqual(self.camera._ring.snapshot(0, 1), (b"init", [(0, 1, b"buffered clip")]))

    def test_second_wait_timeout_propagates_after_cleanup(self):
        timeouts = [TimeoutExpired("fake capture", n) for n in (8, 3)]
        self.process.wait.side_effect = timeouts
        with self.assertRaises(TimeoutExpired) as raised:
            self.invoke("finish_capture")
        self.assertIs(raised.exception, timeouts[1])
        self.assertEqual(self.camera.error, TIMEOUT_MESSAGE)
        self.assert_cleanup_after(call.process.poll(), call.process.send_signal(signal.SIGINT),
                                  call.process.wait(timeout=8), call.process.kill(), call.process.wait(timeout=3))

    def test_buffered_clip_remains_until_close_and_repeated_close_still_clears(self):
        self.invoke("finish_capture")
        self.assertFalse(self.camera._closed)
        self.assertEqual(self.camera._ring.snapshot(0, 1), (b"init", [(0, 1, b"buffered clip")]))
        self.trace.reset_mock()
        self.invoke("close")
        self.invoke("close")
        self.assertEqual(self.trace.mock_calls, [call.ring.clear(), call.ring.clear()])
        self.assertIsNone(self.camera._ring.snapshot(0, 1))

    def test_close_on_active_capture_finishes_before_discarding_ring(self):
        self.process.send_signal.side_effect = lambda sig: self.assertFalse(self.camera._closed)
        self.invoke("close")
        self.assertEqual(self.trace.mock_calls, [
            call.process.poll(), call.process.send_signal(signal.SIGINT), call.process.wait(timeout=8),
            call.reader.join(timeout=3), call.logger.join(timeout=3), call.mapper.join(timeout=3), call.recorder.join(timeout=3),
            call.terminate(self.process), call.compressed.close(), call.frames.clear(), call.ring.clear(),
        ])
        self.assertTrue(self.camera._closed)
        self.assertIsNone(self.camera._ring.snapshot(0, 1))
