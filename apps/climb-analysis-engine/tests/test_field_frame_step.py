"""Frame-to-decision integration with synthetic observations, not model inference."""
import json
from fractions import Fraction
from itertools import cycle
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio import engine

try:
    import cv2
    import numpy as np
except ImportError:
    cv2 = np = None


@unittest.skipIf(cv2 is None, "synthetic frame requires OpenCV and NumPy")
class FrameStepTests(unittest.TestCase):
    def setUp(self):
        self.frame = np.zeros((100, 100, 3), dtype=np.uint8)
        box = [10, 10, 90, 95]
        field = self.field = engine.Engine.__new__(engine.Engine)
        field.cv, field.np = cv2, np
        field.detect = Mock(return_value=[box])
        field.decision = engine.Decision()
        field.box = field.previous_gray = field.line = field.line_seen = None
        field.scan = -1
        field.tag_id = field.tag_last = field.tag_since = field.boundary_candidate = None
        field.tag_count = field.boundary_candidate_count = 0
        self.enterContext(patch.object(engine, "background_motion", return_value=(False, 0.0)))
        self.enterContext(patch.object(engine, "seam_color", return_value=np.full(360, 448.0)))
        self.enterContext(patch.object(engine, "seam_contour", return_value=(None, "unknown", 0)))
        self.enterContext(patch.object(engine.time, "perf_counter", side_effect=cycle([10, 10.0125])))

        # The seam is at source y=70. A high logit in each axis marks measured joints.
        self.xy = np.full((1, 133, 2), 50.0)
        self.xy[0, [5, 6, 11, 12]] = [(30, 30), (70, 30), (30, 60), (70, 60)]
        logits = np.zeros((1, 133, 2))
        logits[0, [5, 6, *range(11, 23)], 1] = 1.0
        field.pose = Mock()
        field.pose.preprocess.return_value = (object(), (50, 50), (100, 100))
        field.pose.inference.return_value = (logits, logits)
        field.pose.postprocess.return_value = (self.xy, None)
        # ROI-relative corners become (40, 40)..(45, 45), inside the torso.
        marker = np.array([[(30, 30), (35, 30), (35, 35), (30, 35)]], dtype=np.float32)
        field.tags = Mock()
        field.tags.detectMarkers.return_value = ([marker], np.array([[7]]), None)

    def step(self, pts, left_y=50, right_y=50):
        self.xy[0, [15, 17, 18, 19], 1] = left_y
        self.xy[0, [16, 20, 21, 22], 1] = right_y
        self.assertTrue(callable(getattr(self.field, "step", None)), "No frame-to-decision step")
        return self.field.step(self.frame, pts)

    def test_asymmetric_feet_arrive_in_order_with_source_time_and_separate_overlay(self):
        overlay, row = self.step(4.75, left_y=80)
        self.assertEqual((row["left"], row["right"], row["vote"]), ("DOWN", "UP", "TRANSITION"))
        self.assertEqual((row["t"], row["inference_ms"]), (4.75, 12.5))
        self.assertEqual((row["person"], row["mat"]), (True, True))
        self.assertEqual(json.loads(json.dumps(row, allow_nan=False))["mat_line"][0], [0.0, 70.0])
        self.assertEqual((overlay.shape, overlay.dtype), (self.frame.shape, self.frame.dtype))
        self.assertFalse(np.shares_memory(overlay, self.frame))
        self.assertTrue(overlay.any())
        self.assertFalse(self.frame.any())

    def test_bilateral_air_then_contact_emits_one_cut_at_first_landing_pts(self):
        air = [self.step(5 + i * .25)[1] for i in range(12)]
        self.assertEqual([row["state"] for row in air[:5]], ["TRANSITION"] * 4 + ["CLIMBING"])
        self.assertTrue(all(row["vote"] == "AIR" for row in air))
        contact = [self.step(t, 80, 80)[1] for t in (8, 8.25, 8.5, 8.75)]
        self.assertTrue(all(row["vote"] == "MAT" and row["evidence"]["reliable_bilateral"]
                            for row in contact))
        self.assertEqual(contact[2]["state"], "ON_THE_MAT")
        self.assertEqual([(row["t"], row["cut"]) for row in air + contact if row["cut"]],
                         [(8.5, {"start": 4.0, "takeoff": 5.0, "end": 8.0})])

    def test_two_overlapping_people_cannot_reuse_the_stable_marker_or_infer_a_landing(self):
        rows = [self.step(i * .25)[1] for i in range(5)]
        self.assertEqual([row["marker"] for row in rows], [None, None, 7, 7, 7])
        self.assertEqual(rows[-1]["state"], "CLIMBING")
        self.field.detect.return_value = [[10, 10, 90, 95], [12, 12, 88, 93]]
        self.field.tags.reset_mock()
        self.field.pose.reset_mock()
        _, row = self.step(1.25)
        self.assertEqual((row["ambiguous"], row["track_conflict"]), (True, True))
        self.assertEqual((row["person"], row["mat"], row["box"]), (False, True, None))
        self.assertEqual((row["vote"], row["cut"], row["marker"]), ("UNKNOWN", None, None))
        self.assertEqual(row["evidence"]["marker_samples"], 0)
        self.field.tags.detectMarkers.assert_not_called()
        self.field.pose.preprocess.assert_not_called()

    def test_file_gap_upper_bound_reaches_decision_and_marker_unchanged(self):
        rows = [self.step(Fraction(us, 1_000_000))[1]
                for us in (200000, 300000, 650001, 950001, 1200000)]
        self.assertEqual(rows[2]["marker"], 7)
        self.assertEqual(rows[-1]["state"], "CLIMBING")
