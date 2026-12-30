import sys
import unittest
from importlib.util import find_spec
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from studio import engine


class SoleEvidenceTests(unittest.TestCase):
    def eligible(self, ankle=(22, 80), heel=(20, 82), toes=((100, 85), (98, 100)),
                 visible=(True, True, False, False)):
        # Distance is positive on the mat side of a known seam at y=70.
        raw = [ankle, heel, *toes]
        self.assertTrue(hasattr(engine, "edge_occluded_sole"), "No edge sole predicate")
        return engine.edge_occluded_sole(raw, visible, 0, 1, (2, 3), 100, 100,
                                         lambda j: raw[j][1] - 70, 5)

    def test_only_observed_heel_and_ankle_beyond_mat_band_qualify(self):
        self.assertTrue(self.eligible())
        for part in ("heel", "ankle"):
            for y in (61, 70, 75):
                with self.subTest(part=part, y=y):
                    self.assertFalse(self.eligible(**{part: (20, y)}))
        for visible in ((False, True, False, False), (True, False, False, False)):
            with self.subTest(visible=visible):
                self.assertFalse(self.eligible(visible=visible))

    def test_every_toe_must_be_unseen_and_outside_the_image(self):
        self.assertTrue(self.eligible(toes=((-1, 88), (20, -1))))
        self.assertFalse(self.eligible(toes=((99, 99), (98, 100))))
        self.assertFalse(self.eligible(toes=((100, 85), (0, 0))))
        self.assertFalse(self.eligible(visible=(True, True, True, False)))


@unittest.skipUnless(find_spec("cv2") and find_spec("numpy"), "requires OpenCV and NumPy")
class SyntheticFrameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import cv2
        import numpy
        cls.cv, cls.np = cv2, numpy

    def scene(self, bent=False):
        x = self.np.arange(360)
        seam = 126 + (abs(x - 180) * .33 if bent else .12 * x)
        frame = self.np.empty((240, len(x), 3), dtype="uint8")
        frame[:] = (36, 140, 195)
        frame[self.np.arange(240)[:, None] >= seam] = (138, 55, 38)
        return frame, seam

    def test_straight_seam_follows_known_slope_across_a_masked_person(self):
        frame, seam = self.scene()
        frame[100:, 140:200] = (20, 20, 20)
        boxes = [(140, 100, 199, 239)]
        self.assertTrue(hasattr(engine, "seam_color"), "No straight seam estimate")
        line = engine.seam_color(frame, boxes)
        self.assertIsNotNone(line)
        self.np.testing.assert_allclose(line, seam, atol=6)
        contour, kind, confidence = engine.seam_contour(frame, boxes)
        self.assertEqual(kind, "straight")
        self.assertGreaterEqual(confidence, .5)
        self.np.testing.assert_allclose(contour, seam, atol=6)

    def test_kinked_mat_edge_is_not_replaced_by_a_straight_line(self):
        frame, seam = self.scene(bent=True)
        self.assertTrue(hasattr(engine, "seam_contour"), "No bent seam estimate")
        contour, kind, confidence = engine.seam_contour(frame, [])
        self.assertEqual(kind, "bent")
        self.assertGreaterEqual(confidence, .5)
        self.np.testing.assert_allclose(contour, seam, atol=6)
        self.assertIsNone(engine.seam_color(frame, []))

    def test_uniform_and_fully_masked_frames_have_no_boundary(self):
        frame, _ = self.scene()
        self.assertTrue(hasattr(engine, "seam_color"), "No boundary uncertainty result")
        for image, boxes in ((self.np.zeros_like(frame), []), (frame, [(0, 0, 359, 239)])):
            with self.subTest(boxes=boxes):
                self.assertIsNone(engine.seam_color(image, boxes))
                contour, kind, confidence = engine.seam_contour(image, boxes)
                self.assertIsNone(contour)
                self.assertEqual((kind, confidence), ("unknown", 0))

    def test_camera_motion_requires_distributed_background_displacement(self):
        np = self.np
        old = np.random.default_rng(740).integers(0, 256, (240, 360), dtype=np.uint8)
        shifted = self.cv.warpAffine(old, np.float32([[1, 0, 16], [0, 1, 4]]), (360, 240),
                                     borderMode=self.cv.BORDER_REFLECT)
        self.assertTrue(hasattr(engine, "background_motion"), "No camera movement evidence")
        moved, support = engine.background_motion(old, shifted)
        self.assertTrue(moved)
        self.assertGreaterEqual(support, .75)
        self.assertFalse(engine.background_motion(old, old)[0])
        mask = np.zeros_like(old)
        mask[50:190, 110:250] = 255
        moved, support = engine.background_motion(old, shifted, mask)
        self.assertFalse(moved)
        self.assertGreaterEqual(support, .75)  # Coherent, but spatially confined.
        self.assertEqual(engine.background_motion(None, shifted), (False, 0.0))
        self.assertEqual(engine.background_motion(np.zeros_like(old), shifted), (False, 0.0))
