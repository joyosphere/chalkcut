"""Deterministic acceptance ordering through the real camera, HTTP and catalog."""
from io import BytesIO
from threading import Event
import unittest
from unittest.mock import Mock, patch

import test_camera_queue_status as queue_status
from field_service_checks import WAIT
from test_field_camera_input_verification import SHOWINFO, STABLE_PTS


class CameraInflightCutTests(unittest.TestCase):
    def test_fault_during_inference_rejects_candidate_but_preserves_prior_save(self):
        self.exercise('inference')

    def test_fault_during_final_tag_check_wins_over_stop_and_missing_detail(self):
        for stop in (False, True):
            with self.subTest(simultaneous_stop=stop):
                self.exercise('qualification', stop)

    def test_accepted_cut_survives_fault_before_disk_publication(self):
        self.exercise('accepted')

    def test_http_stop_after_clock_fault_keeps_error_and_accepted_cuts(self):
        self.exercise('accepted_stop')

    def test_bgr_failure_preserves_already_accepted_exports(self):
        self.exercise('accepted', clock_cause='bgr')

    def test_recording_failure_preserves_first_clock_diagnostic(self):
        for cause in ('pts', 'time_base'):
            with self.subTest(first=cause):
                self.exercise('record_error', clock_cause=cause)

    def exercise(self, order, simultaneous_stop=False, clock_cause="pts"):
        case = queue_status.CameraQueueStatusTests()
        case.setUp()
        try:
            self.run_order(case, order, simultaneous_stop, clock_cause)
        finally:
            case.doCleanups()

    def run_order(self, case, order, simultaneous_stop, clock_cause):
        accepted = order in ('accepted', 'accepted_stop')
        source = case.camera_source()
        source.width, source.height, source.fps = 2, 1, 30
        source._input_time_base = None
        source._measure_input_pts(f'{SHOWINFO} config in time_base: 1/1000000')
        # Only two samples are needed to establish the parser's exact last PTS.
        for n, pts in enumerate(STABLE_PTS[:2]):
            source._measure_input_pts(f'{SHOWINFO} n: {n} pts: {pts}')
        # Produce actual #102 evictions, not a manually assigned terminal count.
        queue_status.camera_stream.FieldCameraStreamTests.selections(source, 5)
        source._process.stdout.read.side_effect = [b'a' * 6] * 5 + [b'']
        source._read()
        self.assertEqual(source.dropped_outputs, 3)
        while not source._queue.empty():
            source._queue.get_nowait()
        source.error = None
        source._eof.clear()
        source.finish_capture, source.close = Mock(), Mock()
        pending, resume, first_save, scheduled, publish = (Event() for _ in range(5))
        self.addCleanup(publish.set)
        self.addCleanup(resume.set)
        calls = []

        def export(start, end, path):
            calls.append((start, end))
            first_save.set()
            if not publish.wait(WAIT):
                raise AssertionError('publication was not released')
            path.write_bytes(b'synthetic-clean')

        submit = case.svc._export.submit
        submissions = []

        def schedule(*args):
            future = submit(*args)
            submissions.append(future)
            if len(submissions) == 2:
                scheduled.set()
            return future

        case.enterContext(patch.object(case.svc._export, 'submit', schedule))
        source.export_clean = Mock(side_effect=export)
        frames = source.frames

        def queued(stop):
            stream = frames(stop)
            for i in range(62):
                if i == 61 and not first_save.wait(WAIT):
                    raise AssertionError('first accepted save never started')
                source._queue.put_nowait((i / 10, b'jpg'))
                yield next(stream)
            if order == 'accepted_stop':
                pause()  # Stop the iterator between the second submit and its next pull.
            yield from stream

        source.frames = queued

        def pause():
            pending.set()
            if not resume.wait(WAIT):
                raise AssertionError('candidate was not released')

        class Engine:
            def step(self, image, t):
                if t == 6.1 and order in ('inference', 'record_error'):
                    pause()  # The actual CameraSource frame has already left its queue.
                row = dict(t=t, person=True, marker=7)
                if t in (3., 6.1):
                    start = 0 if t == 3 else 3.1
                    row['cut'] = dict(start=start, takeoff=start, end=t)
                return image, row

        service = case.svc._live_loop.__globals__
        marker_for = service['marker_for']

        def qualify(samples, takeoff, end, allowed):
            if end == 6.1 and order == 'qualification':
                pause()
            return marker_for(samples, takeoff, end, allowed)

        case.enterContext(patch.dict(service, marker_for=qualify))
        case.enterContext(patch.dict(case.svc._live_loop.__globals__, _member_owns_attempt=
            lambda session, cut, tag: session == 1 and tag == 7 and
            (cut['start'], cut['end']) in ((0, 3), (3.1, 6.1))))
        case.engine.side_effect = Engine
        case.open_camera.return_value = source
        case.request('/api/live/start', 202, {'device': '0', 'ids': [7]})
        try:
            self.assertTrue((scheduled if accepted else pending).wait(WAIT))
            if order == 'accepted_stop':
                self.assertTrue(pending.wait(WAIT))
            self.assertEqual(case.svc.lib.catalog(), [])  # Prior save is still unpublished.
            before = case.status()
            duplicate = f'{SHOWINFO} n: 2 pts: {STABLE_PTS[1]}'
            changed_base = f'{SHOWINFO} config in time_base: 1/90000'
            if clock_cause == 'bgr':
                source._process.stdout.read.side_effect = OSError('BGR pipe failed')
                source._read()
            else:
                source._measure_input_pts(duplicate if clock_cause == 'pts' else changed_base)
            self.assertTrue(source._clock_discontinuous)
            if order == 'accepted_stop':
                case.request('/api/live/stop', 202, {})
            if order == 'record_error':
                source._measure_input_pts(changed_base if clock_cause == 'pts' else duplicate)
                source._compressed = BytesIO(b'short')
                source._record()
            if simultaneous_stop:
                source._clock_detail = None
                source.error = None  # Flag can precede detail; a simultaneous Stop must not hide it.
                case.svc._stop.set()
        finally:
            resume.set()
            publish.set()
        case.join()
        self.assertEqual(before['seq'], 62 if accepted else 61)
        live = case.status()
        expected = [(0, 3), (3.1, 6.1)] if accepted else [(0, 3)]
        self.assertEqual(sorted(calls), expected)
        catalog = case.svc.lib.catalog()
        self.assertEqual(sorted((c['start'], c['end']) for c in catalog), expected)
        for clip in catalog:
            self.assertEqual(clip['markerId'], 7)
            for asset in ('clean', 'overlay', 'trace', 'poster'):
                path = case.svc.lib.clips / clip[asset].removeprefix('/media/')
                self.assertTrue(path.is_file(), path)
        self.assertEqual(live['seq'], 62 if accepted else 61)
        self.assertEqual((live['saved'], live['skipped']), (len(expected), 0))
        self.assertEqual(live['status'], 'error')
        if order == 'record_error':
            expected_detail = ('Camera input timestamps are invalid or non-monotonic; capture stopped.'
                               if clock_cause == 'pts' else 'Camera input time base changed; capture stopped.')
            self.assertEqual(live['detail'], expected_detail)
        elif clock_cause == 'bgr':
            self.assertEqual(live['detail'], 'BGR pipe failed')
        else:
            self.assertIn('clock' if simultaneous_stop else 'non-monotonic', live['detail'])
        self.assertEqual(live[queue_status.FIELD], 3)
        self.assertIsNone(case.svc._camera_source)
        source._process.terminate.assert_called_once_with()
        source.finish_capture.assert_called_once_with()
        source.close.assert_called_once_with()
        case.open_camera.return_value = case.camera
        case.camera.dropped_outputs = 0
        case.start()
        self.assertTrue(case.camera.idle.wait(WAIT))
        live = case.status()
        self.assertEqual((live['session'], live['saved'], live[queue_status.FIELD]), (2, 0, 0))
