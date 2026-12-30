"""A missing source PTS while one result is in flight and another is queued."""
from io import BytesIO
import unittest
from unittest.mock import Mock, patch

import test_camera_queue_status as queue_status


# Captured from FFmpeg lavfi color at 30 Hz, with frame 60 set to NAN.
NOPTS = ("[showinfo@capture_pts @ 0xab1028cc0] n:  60 pts:  NOPTS pts_time:NOPTS   "
         "duration:      1 duration_time:0.0333333 fmt:yuv420p cl:unspecified sar:1/1 "
         "s:16x16 i:P iskey:1 type:I")
CLOCK_ERROR = "Camera input timestamps are invalid or non-monotonic; capture stopped."


class CameraMissingPtsTests(unittest.TestCase):
    def setUp(self):
        self.case = queue_status.CameraQueueStatusTests()
        self.addCleanup(self.case.doCleanups)
        # Use the stream fixture's scalar arithmetic even when NumPy is installed.
        with patch.object(queue_status.camera_stream, "find_spec", return_value=None):
            self.case.setUp()
        self.source = self.case.camera_source()
        self.source._native = self.source.width, self.source.height = (16, 16)
        self.source._selection.end_metadata("mapping")  # Results are injected directly into the queue.
        self.source.fps = 30
        self.source.finish_capture, self.source.close = Mock(), Mock()
        self.case.open_camera.return_value = self.source
        self.log("Stream #0:0: Video: rawvideo, 16x16",
                 "[showinfo@capture_pts] config in time_base: 1/30",
                 *(f"[showinfo@capture_pts] n: {i} pts: {i}" for i in range(60)))
        self.assertTrue(self.source.capture_info["input_verified"])
        self.steps = []
        self.submit = self.enterContext(patch.object(self.case.svc._export, "submit",
                                                     wraps=self.case.svc._export.submit))

    def log(self, *lines):
        self.source._process.stderr = BytesIO(("\n".join(lines) + "\n").encode())
        self.source._log()

    def run_camera(self, *lines, stop=False):
        source = self.source
        source._first.set()
        for t in (0., .1):
            source._queue.put_nowait((t, b"preview"))

        def step(image, t):
            self.steps.append(t)
            row = {"t": t}
            if t == .1:
                self.assertEqual(self.case.status()["seq"], 1)
                source._queue.put_nowait((.2, image))
                self.log(*lines)
                if stop:
                    self.case.request("/api/live/stop", 202, {})
            if t > 0:
                row["cut"] = {"start": 0., "takeoff": 0., "end": t}
            if t == .2:
                source._process.stdout.read.return_value = b""
                source._read()  # Ordinary EOF after the queued output is consumed.
            return image, row

        self.case.engine.return_value.step.side_effect = step
        self.case.engine.side_effect = None
        self.case.start()
        self.case.join()
        return self.case.status()

    def assert_fault(self, live):
        self.assertEqual(live["detail"], CLOCK_ERROR)
        self.assertEqual((live["saved"], live["skipped"], live["lastDecision"]), (0, 0, None))
        self.assertEqual(live[queue_status.FIELD], 0)
        self.assertEqual(self.steps, [0., .1])
        self.submit.assert_not_called()
        self.source._process.terminate.assert_called_once_with()

    def test_missing_pts_rejects_inflight_and_queued_results(self):
        live = self.run_camera(NOPTS)
        self.assertEqual(live["seq"], 1)
        self.assertEqual(live["status"], "error")
        self.assert_fault(live)

    def test_stop_after_missing_pts_preserves_first_clock_error(self):
        live = self.run_camera(NOPTS, stop=True)
        self.assertEqual(live["status"], "error")
        self.assertEqual(live["seq"], 1)
        self.assert_fault(live)

    def test_valid_pts_and_unrelated_logs_allow_results_until_eof(self):
        live = self.run_camera("diagnostic n: 60 pts: NOPTS",
                               NOPTS.replace("capture_pts", "capture_pts_shadow"),
                               "[showinfo@capture_pts] n: 60 pts: 60")
        self.assertEqual((live["seq"], live["skipped"]), (3, 2))
        self.assertEqual(live["status"], "error")
        self.assertIn("Camera stream ended after capture started", live["detail"])
        self.source._process.terminate.assert_not_called()

    def test_valid_pts_allows_normal_stop(self):
        live = self.run_camera("[showinfo@capture_pts] n: 60 pts: 60", stop=True)
        self.assertEqual((live["seq"], live["status"], live["detail"]), (1, "stopped", "Camera is off."))
        self.source._process.terminate.assert_not_called()
