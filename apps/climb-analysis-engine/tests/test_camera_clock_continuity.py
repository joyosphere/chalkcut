"""Synthetic clock failure through the real service, catalog and HTTP handler."""
from statistics import median
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_camera_queue_status as queue_status
from test_field_camera_input_verification import STABLE_PTS, SHOWINFO, Intervals


class CameraClockContinuityTests(unittest.TestCase):
    def test_late_clock_failure_preserves_prior_clip_but_blocks_pending_cut(self):
        case = queue_status.CameraQueueStatusTests()
        case.setUp()
        self.addCleanup(case.doCleanups)
        source = case.camera_source()
        source.width, source.height, source.fps = 2, 1, 30
        source._native = source.actual_width, source.actual_height = (2, 1)
        source._input_pts, source._input_time_base = [], None
        source._input_verified = Event()
        source.actual_fps = None
        clock_np = SimpleNamespace(
            diff=lambda xs: Intervals(b - a for a, b in zip(xs, xs[1:])), median=median)
        with patch.dict(source._measure_input_pts.__globals__, {'np': clock_np}):
            source._measure_input_pts(f'{SHOWINFO} config in time_base: 1/1000000')
            for n, pts in enumerate(STABLE_PTS):
                source._measure_input_pts(f'{SHOWINFO} n: {n} pts: {pts}')
        source.finish_capture, source.close = Mock(), Mock()
        source.export_clean = lambda start, end, path: path.write_bytes(b'synthetic-clean')
        source.dropped_outputs = 3  # Preservation only; #102 tests count actual evictions.
        frames = source.frames

        def simulate(stop):
            stream = frames(stop)
            for i in range(62):
                source._queue.put_nowait((i / 10, b'jpg'))
                if i == 61:
                    source._measure_input_pts(f'{SHOWINFO} n: 61 pts: {STABLE_PTS[-1]}')
                yield next(stream)
            yield next(stream)

        class Engine:
            def step(self, image, t):
                row = dict(t=t, person=True, marker=7)
                if t in (3., 6.1):
                    start = 0 if t == 3 else 3.1
                    row['cut'] = dict(start=start, takeoff=start, end=t)
                return image, row

        case.enterContext(patch.dict(case.svc._live_loop.__globals__, _member_owns_attempt=
            lambda session, cut, tag: session == 1 and tag == 7 and
            (cut['start'], cut['end']) in ((0, 3), (3.1, 6.1))))
        case.engine.side_effect = Engine
        source.frames = simulate
        case.open_camera.return_value = source
        case.request('/api/live/start', 202, {'device': '0', 'ids': [7]})
        case.join()
        live = case.status()
        self.assertEqual([(c['start'], c['end']) for c in case.svc.lib.catalog()], [(0, 3)])
        self.assertEqual(live['seq'], 61)
        self.assertEqual(live['status'], 'error')
        self.assertIn('non-monotonic', live['detail'])
        self.assertEqual(live[queue_status.FIELD], 3)
        self.assertEqual((live['saved'], live['skipped']), (1, 0))
        self.assertIsNone(case.svc._camera_source)
        source._process.terminate.assert_called_once_with()
        source.close.assert_called_once_with()
        case.open_camera.return_value = case.camera
        case.camera.dropped_outputs = 0
        case.start()
        self.assertTrue(case.camera.idle.wait(3))
        live = case.status()
        self.assertEqual((live['session'], live['saved'], live[queue_status.FIELD]), (2, 0, 0))
