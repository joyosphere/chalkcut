"""Two local rules on the same captured calls, with no model, video or trace file."""
from copy import deepcopy
from fractions import Fraction
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.rule_compare import compare_rules
from engine_lab.step_capture import capture_synthetic_segment
from studio import input_release
from studio.engine import Decision, MAX_OBSERVATION_GAP
from test_step_capture import SyntheticField

FIELD = "checkout-decision"
NO_EDGE = "synthetic-no-terminal-edge-v1"


def samples():
    for i in range(38):
        feet = ("UP", "UP") if i < 31 else ("DOWN", "DOWN")
        flags = dict(valid=True, shins=(False, False), thighs=(False, False),
                     low=(False, False), reliable_bilateral=31 <= i < 34,
                     terminal_edge_contact=i == 34, reset=False)
        yield Fraction(i, 10), (feet, flags)


class RuleCompareTests(unittest.TestCase):
    def capture(self, rows, segment_id):
        source = input_release.InputSource(lambda: SyntheticField([]), None, MAX_OBSERVATION_GAP)
        with patch.object(input_release, "select_release", return_value=source):
            return capture_synthetic_segment("synthetic", segment_id, rows)

    def direct(self, rows, rule):
        machine = Decision()
        out = []
        for t, (feet, flags) in rows:
            if rule == NO_EDGE:
                flags = dict(flags, terminal_edge_contact=False)
            out.append(machine.step(t, *feet, **flags))
        return rule, tuple(out)

    def test_two_rules_match_direct_steps_and_land_on_different_frames(self):
        rows = list(samples())
        segment = self.capture(rows, 7)
        before = deepcopy(segment)
        a, b = self.direct(rows, FIELD), self.direct(rows, NO_EDGE)
        self.assertEqual([i for i, row in enumerate(a[1]) if row["cut"]], [34])
        self.assertEqual([i for i, row in enumerate(b[1]) if row["cut"]], [36])
        for first, second in ((a, b), (b, a)):
            self.assertEqual(compare_rules(segment, first[0], second[0]),
                             (segment.input_sha256, 7, first, second))
            self.assertEqual(segment, before)

    def test_same_rule_control_runs_both_sides(self):
        rows = list(samples())
        segment = self.capture(rows, 8)
        for rule in (FIELD, NO_EDGE):
            expected = self.direct(rows, rule)
            result = compare_rules(segment, rule, rule)
            self.assertEqual(result, (segment.input_sha256, 8, expected, expected))
            self.assertIsNot(result.baseline.rows[0], result.candidate.rows[0])

    def test_restart_never_inherits_active_or_pending_landing(self):
        rows = list(samples())
        active = self.capture(rows[:34], 1)
        restart = self.capture(rows[34:], 2)
        compare_rules(active, FIELD, NO_EDGE)
        a, b = self.direct(rows[34:], FIELD), self.direct(rows[34:], NO_EDGE)
        self.assertTrue(all(r["state"] == "ON_THE_MAT" and r["cut"] is None for r in a[1]))
        self.assertEqual(compare_rules(restart, FIELD, NO_EDGE), (restart.input_sha256, 2, a, b))

    def test_unknown_rule_is_not_a_fallback(self):
        segment = self.capture([], 0)
        for first, second in (("other", FIELD), (NO_EDGE, "other")):
            with self.assertRaises(ValueError):
                compare_rules(segment, first, second)

    def test_requires_a_captured_immutable_observation_tuple(self):
        from dataclasses import replace
        segment = self.capture(list(samples()), 0)
        for bad in (segment.observations, replace(segment, observations=iter(segment.observations))):
            with self.assertRaises(TypeError):
                compare_rules(bad, FIELD, NO_EDGE)
