from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.source_clock import SourceClock


class ClockTests(unittest.TestCase):
    def setUp(self):
        self.a = SourceClock("a", max_gap_us=100_000)

    def test_rational_video_clock_retains_nonzero_origin_and_uneven_cadence(self):
        ticks = [90_001, 90_002, 93_007, 99_001]
        stamps = [self.a.observe(pts=t, timebase=(2, 180_000)) for t in ticks]
        self.assertEqual([s.capture_us for s in stamps], [1_000_011, 1_000_022, 1_033_411, 1_100_011])
        self.assertEqual([s.elapsed_us for s in stamps], [None, 11, 33_389, 66_600])
        self.assertEqual([s.pts for s in stamps], ticks)
        self.assertTrue(all(s.timebase == (2, 180_000) and s.clock == ("pts", "a") for s in stamps))
        self.assertTrue(all(s.source == "a" and s.epoch == 0 for s in stamps))

    def test_interleaved_sources_do_not_share_elapsed_time(self):
        b = SourceClock("b", max_gap_us=100_000)
        values = [(clock.observe(pts=t, timebase=(1, 1_000)).elapsed_us)
                  for clock, t in [(self.a, 10), (b, 500), (self.a, 17), (b, 511)]]
        self.assertEqual(values, [None, None, 7_000, 11_000])

    def test_negative_pts_floor_duplicate_and_large_integers(self):
        for t, expected in [(-1, -1), (2**56 + 3, 36_028_797_018_963_969)]:
            with self.subTest(t=t):
                clock = SourceClock("file", max_gap_us=50)
                first, duplicate = [clock.observe(pts=t, timebase=(1, 2_000_000)) for _ in range(2)]
                self.assertEqual((first.pts, first.capture_us), (t, expected))
                self.assertEqual((duplicate.epoch, duplicate.elapsed_us, duplicate.reason), (0, 0, None))

    def test_gap_policy_uses_exact_time_and_never_bridges_gap(self):
        ticks = [0, 199_998, 399_998, 599_999, 600_013]
        stamps = [self.a.observe(pts=t, timebase=(1, 2_000_000)) for t in ticks]
        self.assertEqual([(s.epoch, s.elapsed_us, s.reason) for s in stamps],
                         [(0, None, None), (0, 99_999, None), (0, 100_000, None),
                          (1, None, "gap"), (1, 7, None)])

    def test_reversal_within_one_microsecond_restarts_epoch(self):
        stamps = [self.a.observe(pts=t, timebase=(1, 2_000_000)) for t in [1, 0, 4]]
        self.assertEqual([(s.epoch, s.elapsed_us, s.reason) for s in stamps],
                         [(0, None, None), (1, None, "regression"), (1, 2, None)])

    def test_gap_policy_must_be_explicit_nonnegative_integer(self):
        for invalid in [-1, 1.5, True, None]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                SourceClock("a", max_gap_us=invalid)

    def test_reconnect_and_reported_loss_invalidate_adjacent_frames(self):
        self.a.observe(pts=50, timebase=(1, 1_000))
        for epoch, reason in enumerate(["reconnect", "loss"], 1):
            event = self.a.interrupt(reason)
            self.assertEqual((event.epoch, event.capture_us, event.elapsed_us, event.reason),
                             (epoch, None, None, reason))
            first, next_ = [self.a.observe(pts=t, timebase=(1, 1_000)) for t in (51, 52)]
            self.assertEqual((first.epoch, first.elapsed_us, next_.elapsed_us), (epoch, None, 1_000))

    def test_missing_time_is_not_elapsed_evidence(self):
        self.a.observe(pts=3, timebase=(1, 100))
        missing = self.a.observe()
        self.assertEqual((missing.epoch, missing.clock, missing.capture_us, missing.reason),
                         (1, None, None, "missing_time"))
        again = self.a.observe(pts=4, timebase=(1, 100))
        self.assertEqual((again.epoch, again.elapsed_us), (1, None))

    def test_bad_timebase_is_not_rescued_by_acquisition(self):
        for tb in [None, (0, 1), (1, 0), (-1, -2), (1.5, 10), (True, 10), (1,)]:
            with self.subTest(tb=tb):
                self.a.observe(pts=1, timebase=(1, 100))
                bad = self.a.observe(pts=2, timebase=tb, acquisition_us=10, acquisition_origin="host")
                self.assertEqual((bad.reason, bad.capture_us, bad.pts, bad.timebase),
                                 ("invalid_timebase", None, 2, tb))
                self.assertIsNone(self.a.observe(pts=3, timebase=(1, 100)).elapsed_us)

    def test_noninteger_pts_is_not_capture_time(self):
        for pts in [True, 1.5]:
            with self.subTest(pts=pts):
                event = self.a.observe(pts=pts, timebase=(1, 1))
                self.assertEqual((event.reason, event.capture_us), ("invalid_pts", None))

    def test_only_named_integer_acquisition_time_is_evidence(self):
        for us, origin in [(7, None), (7, " "), (7, 42), (7.5, "host"), (True, "host")]:
            with self.subTest(us=us, origin=origin):
                self.a.observe(pts=1, timebase=(1, 100))
                bad = self.a.observe(acquisition_us=us, acquisition_origin=origin)
                self.assertEqual((bad.capture_us, bad.clock, bad.reason), (None, None, "invalid_acquisition"))
                self.assertIsNone(self.a.observe(pts=2, timebase=(1, 100)).elapsed_us)

    def test_clock_switches_and_pts_priority(self):
        events = [
            dict(pts=9, timebase=(1, 1_000), acquisition_us=888, acquisition_origin="host"),
            dict(acquisition_us=9_001, acquisition_origin="host"),
            dict(acquisition_us=9_010, acquisition_origin="host"),
            dict(acquisition_us=9_011, acquisition_origin="other"),
            dict(pts=10, timebase=(1, 1_000)),
            dict(pts=11, timebase=(1, 1_000), pts_origin="replacement"),
        ]
        stamps = [self.a.observe(**event) for event in events]
        self.assertEqual([s.capture_us for s in stamps], [9_000, 9_001, 9_010, 9_011, 10_000, 11_000])
        self.assertEqual([s.clock for s in stamps], [("pts", "a"), ("acquisition", "host"),
                         ("acquisition", "host"), ("acquisition", "other"), ("pts", "a"), ("pts", "replacement")])
        self.assertEqual([s.epoch for s in stamps], [0, 1, 1, 2, 3, 4])
        self.assertEqual([s.reason for s in stamps], [None, "clock_switch", None] + ["clock_switch"] * 3)
        self.assertEqual([s.elapsed_us for s in stamps], [None, None, 9, None, None, None])
        self.assertEqual((stamps[0].acquisition_us, stamps[0].acquisition_origin), (888, "host"))
        self.assertIsNone(stamps[1].pts)

    def test_clock_identity_must_be_named(self):
        with self.assertRaises(ValueError):
            SourceClock(" ", max_gap_us=1)
        bad = self.a.observe(pts=0, timebase=(1, 1), pts_origin="")
        self.assertEqual((bad.reason, bad.clock, bad.capture_us), ("invalid_origin", None, None))

    def test_interruption_requires_a_reason(self):
        with self.assertRaises(ValueError):
            self.a.interrupt("")
