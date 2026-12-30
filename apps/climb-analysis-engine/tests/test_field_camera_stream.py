from collections import deque
from importlib.util import find_spec
from io import BytesIO
from fractions import Fraction
from queue import Empty, Queue
from threading import Event
import unittest
from unittest.mock import Mock, call, patch

from test_field_camera_input_verification import load_media
from test_field_media_ring import INIT, fragment


class PixelBytes:
    """Minimal byte view for the default interpreter without NumPy."""
    def __init__(self, raw, dtype):
        self.view = memoryview(raw).cast(dtype)

    def reshape(self, *shape):
        return self.view.cast("B", shape).tolist()


class FieldCameraStreamTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()
        if find_spec("numpy"):
            import numpy
            self.media.np = numpy
        else:
            self.media.np.frombuffer, self.media.np.uint8 = PixelBytes, "B"
        # Only the pipe consumers are under test; never start capture or touch disk.
        self.s = self.source()

    def source(self):
        s = object.__new__(self.media.CameraSource)
        s._native = (1920, 1080)
        s.actual_width = s.actual_height = s.actual_fps = None
        s.analysis_height, s.analysis_width = 1, 2
        s._logs = deque(maxlen=30)
        s._input_pts = []
        s._input_time_base = s.error = None
        s._closed = s._capture_finished = False
        s._first, s._ready, s._eof, s._input_verified = (Event() for _ in range(4))
        s._process = Mock()
        s._process.poll.return_value = None
        s._queue = Queue(maxsize=2)
        s._selection = self.media.CameraJoin("fixture", 6)
        s._ring = self.media._MemoryRing()
        return s

    @staticmethod
    def selections(s, count):
        # A known FFmpeg output-to-original mapping for queue-only tests.
        if not s._input_pts:
            s._input_pts = [0]
        for n in range(count):
            s._selection.original(n, s._input_pts[0] + n, Fraction(1, 10))
            s._selection.mapping(n, n)
        s._selection.end_metadata("original")
        s._selection.end_metadata("mapping")

    def handler(self, name, behaviour):
        method = getattr(self.s, name, None)
        self.assertTrue(callable(method), behaviour)
        return method

    def test_output_geometry_is_ignored_but_named_input_pts_still_arrive(self):
        s = self.s
        s._process.stderr = BytesIO(
            b"Stream #0:0: Video: rawvideo, 1920x1080\nOutput #0, rawvideo\n"
            b"Stream #0:0: Video: rawvideo, 640x480\n"
            b"[showinfo@capture_pts] config in time_base: 1/1000\n"
            b"[showinfo@capture_pts] n: 0 pts: 91000\n"
        )
        self.handler("_log", "output dimensions must not replace native input metadata")()
        self.assertEqual((s.actual_width, s.actual_height), (1920, 1080))
        self.assertEqual(s._input_pts, [91000])
        self.assertFalse(s._input_verified.is_set())
        self.assertIsNone(s.error)
        s._process.terminate.assert_not_called()

    def test_wrong_input_is_not_rescued_by_matching_output(self):
        s = self.s
        s._process.stderr = BytesIO(b"Stream #0:0: Video: rawvideo, 640x480\nOutput #0\n"
                                    b"Stream #0:0: Video: rawvideo, 1920x1080\n")
        self.handler("_log", "a mismatched native input must stop capture")()
        self.assertEqual((s.actual_width, s.actual_height), (640, 480))
        self.assertIn("640x480, not requested native 1920x1080", s.error)
        self.assertIn("1920x1080", s._logs[-1])
        s._process.terminate.assert_called_once_with()

    def test_diagnostic_pipe_failure_only_sets_error_while_open(self):
        log = self.handler("_log", "unexpected diagnostic pipe loss must be reported")
        self.s._process.stderr.readline.side_effect = OSError("pipe")
        log()
        self.assertIn("diagnostic stream ended unexpectedly", self.s.error)
        self.s._closed, self.s.error = True, None
        log()
        self.assertIsNone(self.s.error)

    def test_overflow_keeps_latest_complete_frames_in_preview_clock_order(self):
        s = self.s
        s._input_time_base, s._input_pts = .001, [91000, 91034, 91067]
        self.selections(s, 3)
        raw = BytesIO(bytes(range(18)))
        states = []

        def read_frame(size):
            states.append((s._first.is_set(), s._ready.is_set(), s._eof.is_set()))
            return raw.read(size)

        s._process.stdout.read.side_effect = read_frame
        self.handler("_read", "complete frames must reach the bounded preview queue")()
        self.assertEqual(s._process.stdout.read.call_args_list, [call(6)] * 4)
        self.assertEqual(states, [(False, False, False)] + [(True, True, False)] * 3)
        self.assertTrue(s._eof.is_set())
        self.assertFalse(s._input_verified.is_set())
        self.assertIn("ended after capture started", s.error)
        self.assertEqual(s._queue.qsize(), 2)
        frames = s.frames(Event())
        kept = [next(frames), next(frames)]
        self.assertEqual([stamp["index"] for stamp, _ in kept], [1, 2])
        self.assertEqual([stamp["playback"] for stamp, _ in kept], [.1, .2])
        self.assertEqual([[list(pixel) for pixel in frame[0]] for _, frame in kept],
                         [[[6, 7, 8], [9, 10, 11]], [[12, 13, 14], [15, 16, 17]]])
        # Buffered frames take precedence over a terminal error; no timer is needed.
        s._queue = Mock()
        s._queue.get.side_effect = Empty
        with self.assertRaisesRegex(self.media.MediaError, "ended after capture started"):
            next(frames)

    def exercise_queue(self, source, *, eager=False, drain_on_overflow=False):
        # Five complete 2x1 BGR outputs followed by ordinary EOF.
        self.selections(source, 5)
        raw = BytesIO(b"".join(bytes([i]) * 6 for i in range(5)))
        frames = source.frames(Event())
        seen = []

        def drain():
            while not source._queue.empty():
                stamp, pixels = next(frames)
                seen.append((stamp["playback"], int(pixels[0][0][0])))

        def read(size):
            if eager:
                drain()
            return raw.read(size)

        evict = source._queue.get_nowait

        def contested_get():
            if drain_on_overflow:
                drain()  # Consumer wins between the failed put and producer get.
            return evict()

        source._process.stdout.read.side_effect = read
        with patch.object(source._queue, "get_nowait", contested_get):
            source._read()
        self.assertTrue(source._eof.is_set())
        drain()
        with self.assertRaisesRegex(self.media.MediaError, "ended after capture started"):
            next(frames)
        return seen

    def test_only_evicted_outputs_count_for_fast_and_slow_consumers(self):
        for eager, retained in [(True, [0, 1, 2, 3, 4]), (False, [3, 4])]:
            with self.subTest(eager=eager):
                s = self.source()
                seen = self.exercise_queue(s, eager=eager)
                self.assertEqual(seen, [(i / 10, i) for i in retained])
                self.assertEqual(getattr(s, "dropped_outputs", None), 5 - len(seen))

    def test_consumer_winning_overflow_race_does_not_count_as_eviction(self):
        seen = self.exercise_queue(self.s, drain_on_overflow=True)
        self.assertEqual(seen, [(i / 10, i) for i in range(5)])
        self.assertEqual(getattr(self.s, "dropped_outputs", None), 0)

    def test_new_camera_starts_at_zero_without_resetting_previous_count(self):
        self.exercise_queue(self.s)
        fresh = self.source()
        self.assertEqual(getattr(fresh, "dropped_outputs", None), 0)
        self.assertEqual(self.s.dropped_outputs, 3)

    def test_short_first_frame_wakes_waiter_without_claiming_a_first_frame(self):
        s = self.s
        s._process.stdout = BytesIO(b"short")
        self.handler("_read", "even EOF before a complete frame must wake the waiter")()
        self.assertTrue(s._ready.is_set() and s._eof.is_set())
        self.assertFalse(s._first.is_set() or s._input_verified.is_set())
        self.assertTrue(s._queue.empty())
        self.assertIn("Partial camera BGR", s.error)
        self.assertIn("Partial camera BGR", s._capture_error())

    def test_intentional_finish_during_read_does_not_report_disconnect(self):
        s = self.s
        self.selections(s, 1)
        parts = iter((b"abcdef", b"end"))

        def read(size):
            part = next(parts)
            if len(part) < size:
                s._capture_finished = True
            return part

        s._process.stdout.read.side_effect = read
        self.handler("_read", "intentional capture finish must not report a disconnect")()
        self.assertTrue(s._first.is_set() and s._ready.is_set() and s._eof.is_set())
        self.assertIsNone(s.error)
        self.assertEqual(s._queue.qsize(), 1)
        self.assertEqual(list(s.frames(Event())), [])

    def test_decoder_pipe_error_wakes_waiter_and_preserves_reason(self):
        s = self.s
        s._process.stdout.read.side_effect = OSError("decoder unavailable")
        self.handler("_read", "the reader must expose pipe errors and release waiters")()
        self.assertEqual(s.error, "decoder unavailable")
        self.assertFalse(s._first.is_set())
        self.assertTrue(s._eof.is_set() and s._ready.is_set())

    def test_iterator_reports_process_exit_only_after_empty_queue(self):
        s = self.s
        s._eof.set()
        s._queue = Mock()
        s._queue.get.side_effect = [Empty, (.4, b"frame"), Empty]
        s._process.poll.side_effect = [None, 1]
        frames = self.handler("frames", "a live process may deliver a frame after an empty read")(Event())
        self.assertEqual(next(frames), (.4, b"frame"))
        with self.assertRaisesRegex(self.media.MediaError, "ended before a verified first frame"):
            next(frames)

    def test_iterator_stops_without_waiting_for_another_frame(self):
        frames = self.handler("frames", "an external stop or closure must stop iteration")
        self.s._queue = Mock()
        stop = Event()
        stop.set()
        self.assertEqual(next(frames(stop), None), None)
        self.s._closed = True
        self.assertEqual(next(frames(Event()), None), None)
        self.s._queue.get.assert_not_called()

    def test_compressed_fragments_reach_ring_without_analysis_frames(self):
        s = self.s
        gop = fragment(0)
        s._compressed = BytesIO(INIT + gop)
        self.handler("_record", "the recording pipe must deliver complete GOPs to RAM")()
        self.assertEqual(s._ring.snapshot(0, 1), (INIT, [(0, 1, gop)]))
        self.assertTrue(s._queue.empty())
        self.assertIsNone(s.error)
        s._process.terminate.assert_not_called()

    def test_corrupt_recording_stops_capture(self):
        s = self.s
        s._compressed = BytesIO(b"short")
        self.handler("_record", "a damaged recording must surface an error and terminate capture")()
        self.assertIn("Incomplete compressed recording header", s.error)
        s._process.terminate.assert_called_once_with()

    def test_recording_pipe_failure_during_close_does_not_terminate_again(self):
        s = self.s

        def close_during_read(size):
            s._closed = True
            raise OSError("pipe closed")

        s._compressed = Mock()
        s._compressed.read.side_effect = close_during_read
        self.handler("_record", "closing the recording pipe must not create a spurious error")()
        self.assertIsNone(s.error)
        s._compressed.read.assert_called_once_with(8)
        s._process.terminate.assert_not_called()
