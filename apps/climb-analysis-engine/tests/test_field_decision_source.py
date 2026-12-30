import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from studio.engine import Decision

AIR = ("UP", "UP")
MAT = ("DOWN", "DOWN")
MIXED = ("UP", "DOWN")


def observations(start, count, feet, **flags):
    """Quarter-second source timestamps, with no implicit samples between runs."""
    return [(start + i * 0.25, feet, flags) for i in range(count)]


def replay(*runs):
    decision = Decision()
    return [decision.step(t, *feet, **flags) for run in runs for t, feet, flags in run]


class FieldDecisionTests(unittest.TestCase):
    def test_bilateral_up_requires_a_continuous_second(self):
        rows = replay(observations(2, 1, MAT), observations(2.25, 3, AIR),
                      observations(3, 1, MIXED), observations(3.25, 2, AIR),
                      observations(4, 5, AIR))
        self.assertEqual([r["t"] for r in rows if r["state"] == "CLIMBING"], [5])
        self.assertEqual([r["vote"] for r in rows[:5]], ["MAT", "AIR", "AIR", "AIR", "TRANSITION"])
        self.assertEqual([r["evidence"]["air_elapsed"] for r in rows[-5:]], [0, .25, .5, .75, 1])
        self.assertEqual(rows[-1]["evidence"]["start"], 4)

    def test_half_second_mat_contact_cuts_at_first_contact(self):
        rows = replay(observations(2, 12, AIR), observations(5, 3, MAT))
        self.assertEqual([(r["t"], r["cut"]) for r in rows if r["cut"]],
                         [(5.5, {"start": 1, "takeoff": 2, "end": 5})])
        for key in ("landing_weighted_seconds", "bilateral_down_seconds"):
            self.assertEqual([r["evidence"][key] for r in rows[-3:]], [0, .25, .5])
        self.assertEqual([r["evidence"]["landing_first"] for r in rows[-3:]], [5, 5, 5])
        self.assertEqual([r["state"] for r in rows[-3:]], ["CLIMBING", "CLIMBING", "ON_THE_MAT"])

    def test_minimum_duration_excludes_confirmation_delay_and_pre_roll(self):
        rows = replay(observations(.25, 12, AIR), observations(3.125, 3, MAT))
        self.assertEqual([r["state"] for r in rows[-2:]], ["CLIMBING", "ON_THE_MAT"])
        self.assertTrue(all(r["cut"] is None for r in rows))
        rows = replay(observations(.25, 12, AIR), observations(3.25, 3, MAT))
        self.assertEqual(rows[-1]["cut"], {"start": 0, "takeoff": .25, "end": 3.25})

    def test_brief_contact_mixed_feet_and_missing_input_cannot_land(self):
        rows = replay(observations(2, 12, AIR), observations(5, 2, MAT),
                      observations(5.5, 1, AIR), observations(5.75, 4, MIXED),
                      observations(6.75, 8, MAT, valid=False))
        self.assertEqual([r["state"] for r in rows if r["t"] >= 5], ["CLIMBING"] * 14 + ["UNKNOWN"])
        self.assertTrue(all(r["cut"] is None for r in rows))
        self.assertEqual([r["vote"] for r in rows[-8:]], ["UNKNOWN"] * 8)
        self.assertIsNone(rows[-1]["evidence"]["start"])

    def test_reset_discards_pending_contact_and_requires_fresh_takeoff(self):
        rows = replay(observations(2, 12, AIR), observations(5, 2, MAT),
                      observations(5.5, 1, MAT, reset=True), observations(5.75, 3, MAT),
                      observations(6.5, 12, AIR), observations(9.5, 3, MAT))
        self.assertEqual([r["cut"] for r in rows if r["cut"]],
                         [{"start": 5.5, "takeoff": 6.5, "end": 9.5}])
        reset = next(r for r in rows if r["t"] == 5.5)
        self.assertEqual(reset["state"], "UNKNOWN")
        self.assertIsNone(reset["evidence"]["start"])
        self.assertIsNone(reset["evidence"]["landing_first"])
        self.assertEqual(reset["evidence"]["bilateral_down_seconds"], 0)

    def test_duplicate_and_reversed_source_timestamps_are_rejected(self):
        for second in (2, 1.75):
            with self.subTest(second=second), self.assertRaisesRegex(ValueError, "increase strictly"):
                replay(observations(2, 1, AIR), observations(second, 1, AIR))
