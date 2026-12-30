"""EL3 compares local synthetic bytes, not accuracy or real model outputs."""
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.frame_pair import Frame, compare_frames


LOW = "synthetic-byte-ge-64"
HIGH = "synthetic-byte-ge-128"


class FramePairTests(unittest.TestCase):
    def setUp(self):
        self.frame = Frame("source:7", 5037000, bytes([0, 63, 64, 127, 128, 255]))

    def compare(self, right=None, candidate=LOW):
        return compare_frames(self.frame, right if right is not None else self.frame, LOW, candidate)

    def test_same_counter_receives_unchanged_source_and_matches(self):
        pair = self.compare(Frame(*self.frame))
        self.assertTrue(pair.matches)
        self.assertEqual(pair.baseline, pair.candidate)
        self.assertEqual(pair.baseline.frame, Frame("source:7", 5037000, bytes([0, 63, 64, 127, 128, 255])))
        self.assertEqual(self.frame, pair.baseline.frame)
        self.assertEqual((pair.baseline.stand_in, pair.baseline.count), (LOW, 4))

    def test_different_counters_report_intended_difference(self):
        pair = self.compare(candidate=HIGH)
        self.assertEqual((pair.baseline.count, pair.candidate.count), (4, 2))
        self.assertEqual((pair.baseline.stand_in, pair.candidate.stand_in), (LOW, HIGH))
        self.assertFalse(pair.matches)
        # Identity is not disagreement: both counters can return the same value.
        dark = Frame("source:8", 5067000, b"\x00")
        self.assertTrue(compare_frames(dark, dark, LOW, HIGH).matches)

    def test_rejects_misaligned_source(self):
        for change in (dict(frame_id="source:8"), dict(capture_us=5037001), dict(pixels=b"\xff")):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "source"):
                self.compare(self.frame._replace(**change))

    def test_rejects_mutable_input_on_either_side(self):
        mutable = self.frame._replace(pixels=bytearray(self.frame.pixels))
        for left, right in ((mutable, self.frame), (self.frame, mutable)):
            with self.subTest(left=left), self.assertRaisesRegex(TypeError, "immutable"):
                compare_frames(left, right, LOW, LOW)

    def test_rejects_unknown_stand_in(self):
        with self.assertRaisesRegex(ValueError, "stand-in"):
            self.compare(candidate="not-a-counter")
