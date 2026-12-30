"""Synthetic showinfo lines only; no decoder, device, or service under test."""
from itertools import accumulate
from unittest.mock import Mock, call
import unittest

import test_mov_timing as fixtures
from studio._original_rows import OriginalRows
from studio.mov_timing_owner import open_mov_timing


def config(base="1/3000"):
    return f"[showinfo@original @ 0xabc] config in time_base: {base}, frame_rate: 1/1".encode()


def row(n, pts, size="32x16"):
    return f"[original @ 0xabc] n: {n:4d} pts: {pts} pts_time:0 fmt:gbrp s:{size} i:P".encode()


class OriginalRowTests(unittest.TestCase):
    def setUp(self):
        self.verify, self.join = Mock(return_value="recorded"), Mock()
        self.rows = OriginalRows((32, 16), self.verify)

    def feed(self, line):
        return self.rows.feed(line, self.join)

    def test_only_original_filter_input_config_and_frame_are_evidence(self):
        self.feed(config())
        for noise in (b"trailer " + row(0, 0), row(0, 1).replace(b"original", b"other"),
                      config("0/0").replace(b"config in", b"config out"), b"[original @ 0] color_range:pc"):
            self.assertEqual(self.feed(noise), [])
        self.verify.assert_not_called()
        self.join.original.assert_not_called()
        pts = (1 << 53) + 7
        self.assertIs(self.feed(row(0, pts)), self.join.original.return_value)
        self.verify.assert_called_once_with(0, 0, pts, (1, 3000))
        self.join.original.assert_called_once_with(0, pts=pts, timebase=(1, 3000), pts_origin="recorded")

    def test_missing_config_geometry_or_integer_pts_is_terminal(self):
        for lines in ([row(0, 10)], [config(), row(0, 1, "16x32")], [config(), row(0, "NOPTS")],
                      [config(), row(0, "1.5")], [config(), config("1/0")], [config("0/30")],
                      [config(), config("unknown")], [config(), row(0, 1).replace(b"pts:", b"pts_time:")]):
            rows = OriginalRows((32, 16), self.verify)
            with self.subTest(lines=lines):
                with self.assertRaises(ValueError):
                    for line in lines:
                        rows.feed(line, self.join)
                with self.assertRaises(ValueError):
                    rows.feed(config(), self.join)
                self.join.original.assert_not_called()

    def test_verifier_error_poisoning_precedes_any_forwarding(self):
        self.feed(config("1001/30000"))
        self.verify.side_effect = OSError("file changed")
        with self.assertRaisesRegex(OSError, "file changed"):
            self.feed(row(0, -27))
        self.verify.assert_called_once_with(0, 0, -27, (1001, 30000))
        self.verify.side_effect = None  # A transient error still ends this connection.
        with self.assertRaises(ValueError):
            self.feed(row(0, -27))
        self.join.original.assert_not_called()

    def test_actual_mov_verifier_rejects_first_and_later_disagreement_before_forwarding(self):
        fixtures.MovTimingTests.setUpClass()
        self.mov = fixtures.MovTimingTests.mov
        fixtures.MovTimingTests.setUp(self)
        for bad in (0, 59, 90, None):
            with self.subTest(bad=bad), open_mov_timing(self.path) as timing:
                rows = OriginalRows((32, 16), timing.verify)
                self.join.reset_mock()
                rows.feed(config("1/30000000"), self.join)
                for n in range(120):
                    pts = (330 + n + 105 * (n >= 70) + 3 * (n >= 92)) * 1_000_000 + 1
                    pts += {90: 1_499_999, 91: 500_000}.get(n, 0)
                    if n == bad:
                        with self.assertRaisesRegex(ValueError, "decoder row differs"):
                            rows.feed(row(n, pts + 1), self.join)
                        self.assertEqual(self.join.original.call_count, n)
                        with self.assertRaises(ValueError):
                            rows.feed(row(n, pts), self.join)
                        break
                    rows.feed(row(n, pts), self.join)
                    self.assertEqual(rows.startup_ready, n >= 59)
                    args = self.join.original.call_args
                    self.assertIsNotNone(args)
                    self.assertTrue(args.kwargs["pts_origin"].startswith("mov-media:"))
                    self.assertEqual(args, call(n, pts=pts, timebase=(1, 30_000_000),
                                                pts_origin=args.kwargs["pts_origin"]))
                else:
                    timing.finish()
                    self.assertEqual(self.join.original.call_count, 120)

    def test_cadence_uses_last_44_intervals_at_exact_inclusive_limits(self):
        # 8990 ticks/s makes both 29 and 31 Hz integral (310 and 290 ticks).
        for step in (310, 290):
            rows = OriginalRows((32, 16), self.verify)
            rows.feed(config("1/8990"), self.join)
            for n, pts in enumerate(accumulate([0] + [9000] * 15 + [step] * 44)):
                rows.feed(row(n, pts), self.join)
                self.assertEqual(rows.startup_ready, n == 59)
        # 0.15 s exactly; compensate within the window to preserve its mean and median.
        self.feed(config())
        for n, pts in enumerate(accumulate([0] + [100]*15 + [450] + [50]*7 + [100]*36)):
            self.feed(row(n, pts))
        self.assertTrue(self.rows.startup_ready)

    def test_mean_median_and_largest_gap_each_gate_the_sixtieth_row(self):
        for label, steps in [("mean", [100]*43 + [300]), ("median", [90]*23 + [111]*21),
                             ("gap", [451] + [50]*7 + [100]*36)]:
            with self.subTest(gate=label):
                rows = OriginalRows((32, 16), self.verify)
                self.join.reset_mock()
                rows.feed(config(), self.join)
                times = list(accumulate([0] + [100]*15 + steps))
                for n, pts in enumerate(times[:-1]):
                    rows.feed(row(n, pts), self.join)
                with self.assertRaisesRegex(ValueError, "cadence"):
                    rows.feed(row(59, times[-1]), self.join)
                self.assertEqual(self.join.original.call_count, 59)
                self.assertFalse(rows.startup_ready)
                with self.assertRaises(ValueError):
                    rows.feed(row(60, times[-1] + 100), self.join)
