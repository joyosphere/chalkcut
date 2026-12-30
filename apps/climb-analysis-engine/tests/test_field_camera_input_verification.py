from collections import deque
from io import BytesIO
from importlib.util import module_from_spec, spec_from_file_location
from itertools import accumulate
from pathlib import Path
from statistics import median
import sys
from threading import Event
from types import ModuleType
import unittest
from unittest.mock import Mock, patch


MEDIA = Path(__file__).resolve().parents[1] / "studio" / "media.py"
NATIVE = (2160, 3840)
PTS_ORIGIN = 2_000_000_000_000
STABLE_PTS = tuple(PTS_ORIGIN + index * 33_333 for index in range(60))
SHOWINFO = "[showinfo@capture_pts @ 0x1234]"


class Intervals(list):
    def max(self):
        return max(self)


def load_media():
    spec = spec_from_file_location("studio.media", MEDIA)
    media = module_from_spec(spec)
    # Only scalar cadence arithmetic is needed; no NumPy installation or pixels.
    numpy = ModuleType("numpy")
    numpy.diff = lambda values: Intervals(b - a for a, b in zip(values, values[1:]))
    numpy.median = median
    with patch.dict(sys.modules, {"numpy": numpy}):
        spec.loader.exec_module(media)
    return media


class FieldCameraInputVerificationTests(unittest.TestCase):
    def source(self, dimensions=NATIVE):
        media = load_media()
        camera = getattr(media, "CameraSource", None)
        self.assertIsNotNone(camera, "The sealed camera input verification is not restored")
        # Bypass startup; only the cadence parser and capture metadata are in scope.
        source = object.__new__(camera)
        source._native = NATIVE
        source.actual_width, source.actual_height = dimensions
        source.actual_fps = None
        source._input_pts = []
        source._input_time_base = None
        source._input_verified = Event()
        source._first = Event()
        source._first.set()
        source._eof = Event()
        source._selection = Mock()
        source._process = Mock()
        source.error = None
        source._measure_input_pts(f"{SHOWINFO} config in time_base: 1/1000000, frame_rate: 30/1")
        return source

    def feed(self, source, timestamps, *, start=0, prefix=SHOWINFO):
        for index, pts in enumerate(timestamps, start):
            # Deliberately rounded pts_time cannot distinguish any of these frames.
            source._measure_input_pts(f"{prefix} n: {index} pts: {pts} pts_time:2e+06")

    def test_source_pts_verifies_native_input_only_after_sixty_samples(self):
        source = self.source()
        self.feed(source, STABLE_PTS, prefix="[Parsed_showinfo_0 @ 0x1234]")
        self.assertEqual(source.capture_info["fps_measurement_frames"], 0)

        self.feed(source, STABLE_PTS[:59])
        info = source.capture_info
        self.assertTrue(info["first_frame_received"])
        self.assertEqual(info["fps_measurement_frames"], 59)
        self.assertIsNone(info["actual_fps"])
        self.assertFalse(info["input_verified"])

        self.feed(source, STABLE_PTS[59:], start=59)
        info = source.capture_info
        self.assertEqual((info["requested_width"], info["requested_height"]), NATIVE)
        self.assertEqual((info["actual_width"], info["actual_height"]), NATIVE)
        self.assertEqual(info["fps_measurement_frames"], 60)
        self.assertAlmostEqual(info["actual_fps"], 30, places=3)
        self.assertTrue(info["input_verified"])
        source._process.terminate.assert_not_called()

    def test_long_gap_rejects_input_even_with_near_thirty_mean_and_median_rates(self):
        source = self.source()
        # After warm-up, the 160 ms gap is the only failed cadence criterion.
        intervals = [33_333] * 23 + [28_000] * 20 + [160_000]
        timestamps = [*STABLE_PTS[:15], *accumulate(intervals, initial=STABLE_PTS[15])]
        self.feed(source, timestamps)

        info = source.capture_info
        self.assertEqual(info["fps_measurement_frames"], 60)
        self.assertAlmostEqual(info["actual_fps"], 29.60, places=2)
        self.assertFalse(info["input_verified"])
        self.assertIn("stable native 30 fps", source.error)
        source._process.terminate.assert_called_once_with()

    def test_nonmonotonic_pts_is_rejected_before_cadence_can_be_verified(self):
        source = self.source()
        self.feed(source, [STABLE_PTS[0], STABLE_PTS[1], STABLE_PTS[0]])

        info = source.capture_info
        self.assertEqual(info["fps_measurement_frames"], 2)
        self.assertIsNone(info["actual_fps"])
        self.assertFalse(info["input_verified"])
        self.assertIn("non-monotonic", source.error)
        source._process.terminate.assert_called_once_with()

    def test_stable_cadence_does_not_verify_missing_or_mismatched_native_dimensions(self):
        for dimensions in [(None, None), (3840, 2160)]:
            with self.subTest(dimensions=dimensions):
                source = self.source(dimensions)
                self.feed(source, STABLE_PTS)

                info = source.capture_info
                self.assertEqual((info["actual_width"], info["actual_height"]), dimensions)
                self.assertEqual(info["fps_measurement_frames"], 60)
                self.assertAlmostEqual(info["actual_fps"], 30, places=3)
                self.assertFalse(info["input_verified"])

    def test_late_duplicate_and_backward_pts_stop_capture(self):
        for pts in (STABLE_PTS[-1], STABLE_PTS[0]):
            with self.subTest(pts=pts):
                source = self.source()
                self.feed(source, STABLE_PTS)
                self.feed(source, [pts], start=60)
                self.assertIn('non-monotonic', source.error or '')
                source._process.terminate.assert_called_once_with()

    def test_late_pts_keep_bounded_startup_samples_and_allow_forward_gaps(self):
        source = self.source()
        self.feed(source, STABLE_PTS)
        fps = source.actual_fps
        # Integer precision matters even beyond the exact range of float.
        origin = 2**60
        source._logs = deque(maxlen=30)
        source._process.stderr = BytesIO(''.join(
            f'{SHOWINFO} n: {n} pts: {pts}\n'
            for n, pts in enumerate(range(origin, origin+2000), 60)
        ).encode())
        source._log()
        self.assertEqual(len(source._logs), 30)
        self.assertIsNone(source.error)
        self.assertEqual(source._input_pts, list(STABLE_PTS))
        self.assertEqual(source.actual_fps, fps)
        self.feed(source, [origin+1999], start=2060)
        self.assertIn('non-monotonic', source.error or '')

    def test_established_timebase_accepts_equivalent_but_rejects_change(self):
        source = self.source()
        self.feed(source, STABLE_PTS)
        source._measure_input_pts(f'{SHOWINFO} config in time_base: 2/2000000')
        self.assertIsNone(source.error)
        source._measure_input_pts(f'{SHOWINFO} config in time_base: 1/90000')
        self.assertIn('time base changed', source.error or '')
        source._process.terminate.assert_called_once_with()

    def test_other_branch_and_new_source_do_not_inherit_clock(self):
        old = self.source()
        self.feed(old, STABLE_PTS)
        self.feed(old, [0], prefix='[Parsed_showinfo_0]')
        self.assertIsNone(old.error)
        fresh = self.source()
        self.feed(fresh, range(0, 60*33333, 33333))
        self.assertTrue(fresh._input_verified.is_set())
        self.assertIsNone(fresh.error)

    def test_capture_command_keeps_clock_diagnostics_until_stop(self):
        media = load_media()
        with patch.object(media, 'cameras', return_value=[{'id': '0'}]), \
             patch.object(media.subprocess, 'Popen', side_effect=OSError('command probe')) as popen:
            with self.assertRaises(media.MediaError):
                media.CameraSource('0', 0, False, '/tmp/clock-command-probe')
        args = popen.call_args.args[0]
        graph = args[args.index('-filter_complex') + 1]
        self.assertIn('[cadence]showinfo@capture_pts=checksum=0,nullsink', graph)
        self.assertNotIn('trim=', graph)
        for limit in ('-frames', '-frames:v', '-t', '-to', '-shortest'):
            self.assertNotIn(limit, args)

    def test_shadow_filter_name_cannot_change_clock(self):
        source = self.source()
        self.feed(source, STABLE_PTS)
        shadow = '[showinfo@capture_pts_shadow @ 0x1234]'
        source._measure_input_pts(f'{shadow} config in time_base: 1/90000')
        self.feed(source, [0], prefix=shadow)
        self.assertIsNone(source.error)
        source._process.terminate.assert_not_called()

    def test_clock_fault_while_waiting_cannot_deliver_returned_frame(self):
        source = self.source()
        self.feed(source, STABLE_PTS)
        source._closed = source._capture_finished = False
        source._queue = Mock()

        def dequeue(**kwargs):
            source._measure_input_pts(f'{SHOWINFO} config in time_base: 1/90000')
            return (6.1, b'pending cut')

        source._queue.get.side_effect = dequeue
        with self.assertRaisesRegex(source.frames.__globals__['MediaError'], 'time base changed'):
            next(source.frames(Event()))

    def test_progress_carriage_return_preserves_healthy_startup_diagnostics(self):
        source = self.source()
        source._logs = deque(maxlen=30)
        lines = []
        for n, pts in enumerate(STABLE_PTS):
            prefix = 'frame=  10 fps=30.0 time=00:00:01.00\r' if n % 5 == 0 else ''
            lines.append(f'{prefix}{SHOWINFO} n: {n} pts: {pts}\n')
        source._process.stderr = BytesIO(''.join(lines).encode())
        source._log()
        self.assertTrue(source._input_verified.is_set())
        self.assertEqual(len(source._input_pts), 60)
        self.assertAlmostEqual(source.actual_fps, 30, places=3)
        self.assertIsNone(source.error)
        source._measure_input_pts('frame=10\r[showinfo@capture_pts_shadow @ 0x1] n: 61 pts: 0')
        self.assertIsNone(source.error)

    def test_progress_carriage_return_preserves_late_clock_faults(self):
        for diagnostic, error in (
            ('n: 60 pts: 0', 'non-monotonic'),
            ('config in time_base: 1/90000', 'time base changed'),
        ):
            with self.subTest(diagnostic=diagnostic):
                source = self.source()
                self.feed(source, STABLE_PTS)
                source._logs = deque(maxlen=30)
                source._process.stderr = BytesIO(
                    f'frame=10\r{SHOWINFO} {diagnostic}\n'.encode())
                source._log()
                self.assertIn(error, source.error or '')
                source._process.terminate.assert_called_once_with()
