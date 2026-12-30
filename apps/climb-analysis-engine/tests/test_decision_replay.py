"""Offline parity against the Field decision machine; no detector or model."""
import inspect
from dataclasses import FrozenInstanceError, fields
from fractions import Fraction
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio.engine import Decision
from engine_lab.decision_replay import Observation, replay


V1 = "chalkcut.decision-step.v1"


def sample(t, left="UNKNOWN", right="UNKNOWN", **changes):
    args = dict(t=t, left=left, right=right, valid=True, shins=(False, False),
                thighs=(False, False), low=(False, False), reliable_bilateral=False,
                terminal_edge_contact=False, reset=False)
    return dict(args, **changes)


class DecisionReplayTests(unittest.TestCase):
    def test_contract_requires_every_actual_parameter_and_schema(self):
        expected = {"schema", *list(inspect.signature(Decision.step).parameters)[1:]}
        self.assertEqual({field.name for field in fields(Observation)}, expected)
        raw = dict(schema=V1, **sample(0.0))
        for key in raw:
            with self.subTest(key=key), self.assertRaises(TypeError):
                Observation(**{k: v for k, v in raw.items() if k != key})

    def test_invalid_values_and_mutable_pairs_are_not_evidence(self):
        for field, bad in [("schema", "v2"), ("t", float("nan")), ("t", float("inf")),
                           ("t", True), ("left", "AIR"), ("right", None),
                           ("shins", [True, False]), ("thighs", (True,)), ("low", (1, False)),
                           ("valid", None), ("reset", 1), ("reliable_bilateral", "false"),
                           ("terminal_edge_contact", 0)]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                Observation(**dict(dict(schema=V1, **sample(0.0)), **{field: bad}))

    def test_observation_cannot_be_reassigned(self):
        obs = Observation(schema=V1, **sample(0.0))
        with self.assertRaises(FrozenInstanceError):
            obs.low = (True, True)

    def test_replay_matches_every_direct_row_with_fresh_state(self):
        raw = [sample(i / 10, "UP", "UP") for i in range(31)]
        raw += [sample(i / 10, "DOWN", "DOWN", reliable_bilateral=i < 34,
                       terminal_edge_contact=i == 34) for i in range(31, 35)]
        raw += [sample(3.5, "GUARD", "DOWN", valid=False), sample(3.6, reset=True)]
        machine = Decision()
        direct = tuple(machine.step(**args) for args in raw)
        self.assertEqual(direct[34]["cut"], {"start": 0, "end": 3.1, "takeoff": 0})
        fixed = tuple(Observation(schema=V1, **args) for args in raw)
        self.assertEqual(replay(fixed), direct)
        self.assertEqual(replay(fixed), direct)

    def test_hidden_left_low_changes_next_shin_landing(self):
        outcomes = []
        for anchored in (True, False):
            raw = [sample(i / 10, "UP", "UP") for i in range(11)]
            raw += [sample(1.1, low=(anchored, False)), sample(1.2, shins=(True, False))]
            machine = Decision()
            direct = tuple(machine.step(**args) for args in raw)
            rows = replay(tuple(Observation(schema=V1, **args) for args in raw))
            self.assertEqual(rows, direct)
            outcomes.append(rows)
        a, b = outcomes
        self.assertEqual(a[:-1], b[:-1])
        self.assertEqual((a[-1]["evidence"]["landing_first"], b[-1]["evidence"]["landing_first"]),
                         (1.2, None))

    def test_display_rows_and_predicted_clips_are_not_input(self):
        for row in (Decision().step(0.0), {"start": 0.0, "end": 3.1}):
            with self.subTest(row=row), self.assertRaises(TypeError):
                replay((row,))

    def test_right_shin_and_thigh_keep_their_side_and_weight(self):
        raw = [sample(i / 10, "UP", "UP") for i in range(11)]
        raw += [sample(1.1, right="GUARD", low=(False, True), shins=(False, True)),
                sample(1.2, thighs=(False, True)), sample(1.3, thighs=(True, False))]
        machine = Decision()
        direct = tuple(machine.step(**args) for args in raw)
        self.assertEqual(direct[-1]["evidence"]["landing_weighted_seconds"], 0.06)
        self.assertEqual(replay(tuple(Observation(schema=V1, **args) for args in raw)), direct)

    def test_repeated_time_is_not_reordered_or_repaired(self):
        observation = Observation(schema=V1, **sample(0.0))
        with self.assertRaisesRegex(ValueError, "Source PTS"):
            replay((observation, observation))

    def test_fraction_source_seconds_match_every_direct_row(self):
        raw = [sample(Fraction(i, 10), "UP", "UP") for i in range(1, 12)]
        machine = Decision()
        direct = tuple(machine.step(**args) for args in raw)
        self.assertEqual(direct[-1]["evidence"]["start"], Fraction(1, 10))
        fixed = tuple(Observation(schema=V1, **args) for args in raw)
        self.assertEqual(replay(fixed), direct)
