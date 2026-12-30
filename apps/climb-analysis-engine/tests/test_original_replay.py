"""Compare pinned decision replay with two directly executed synthetic Field releases."""
from dataclasses import replace
from fractions import Fraction
from importlib.util import find_spec
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.decision_replay import replay
from engine_lab.original_replay import replay_original
from engine_lab.step_capture import capture_synthetic_segment
from studio import input_release
import input_release_checks


# The private releases share a frame adapter; only their minimum climb time differs.
FRAME_ADAPTER = b"""
    def step(self, pixel, t):
        feet = self.detector(pixel)
        row = self.decision.step(t, feet, feet, valid=True, shins=(False, False),
                                 thighs=(False, False), low=(False, False),
                                 reliable_bilateral=bool(pixel), terminal_edge_contact=False,
                                 reset=False)
        return None, row
"""


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class OriginalReplayTests(unittest.TestCase):
    def setUp(self):
        fixture = self.fixture = input_release_checks.InputReleaseChecks()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.detector = Mock(side_effect=lambda pixel: "DOWN" if pixel else "UP")
        fixture.models.rt.YOLOX.side_effect = lambda *args, **kwargs: self.detector
        # Point the real verifier at the private Git checkout, not the working tree.
        self.enterContext(patch.object(input_release, "__file__", fixture.verifier.__file__))

    def release(self, source):
        f = self.fixture
        f.path.write_bytes(source + FRAME_ADAPTER)
        f.git("add", ".")
        f.git("commit", "-qm", "synthetic field release")
        return f.git("rev-parse", "HEAD") + ":" + f.session

    def test_three_and_four_second_releases_match_every_field_row_on_each_replay(self):
        samples = tuple((Fraction(i, 10), int(i >= 30)) for i in range(35))
        segments = []
        for source, field_cuts, differences in ((self.fixture.good, [33], []),
                                                (self.fixture.changed, [], [33, 34])):
            pin = self.release(source)
            field = input_release.select_release(pin).create()
            direct = tuple(field.step(pixel, t)[1] for t, pixel in samples)
            self.assertEqual([i for i, row in enumerate(direct) if row["cut"]], field_cuts)
            segment = capture_synthetic_segment(pin, 7, samples)
            segments.append(segment)
            checkout = replay(segment.observations)
            self.assertEqual([i for i, (a, b) in enumerate(zip(direct, checkout, strict=True))
                              if a != b], differences)
            self.detector.reset_mock()
            for _ in range(2):
                actual = replay_original(segment, pin)
                self.detector.assert_not_called()
                self.assertEqual(actual, direct)
                self.assertIs(type(actual[10]["evidence"]["start"]), Fraction)
        a, b = segments
        self.assertEqual(a.observations, b.observations)
        self.assertNotEqual(a.input_sha256, b.input_sha256)

    def test_other_valid_pin_is_rejected_before_replay(self):
        a = self.release(self.fixture.good)
        b = self.release(self.fixture.changed)
        segment = capture_synthetic_segment(b, 7, [(Fraction(0), 0)])
        # A must pass admission, so restore its checkout rather than passing a stale pin.
        self.fixture.git("checkout", "-q", a.split(":")[0])
        input_release.select_release(a).create()
        with patch("engine_lab.original_replay.replay", wraps=replay) as decision_replay:
            with self.assertRaisesRegex(ValueError, "digest"):
                replay_original(segment, a)
            decision_replay.assert_not_called()

    def test_wrong_session_and_unavailable_checkout_do_not_fall_back(self):
        pin = self.release(self.fixture.good)
        segment = capture_synthetic_segment(pin, 1, [(Fraction(0), 0)])
        with self.subTest(reason="session"), self.assertRaisesRegex(RuntimeError, "session"):
            replay_original(segment, pin.split(":")[0] + ":" + "0" * 64)
        self.release(self.fixture.changed)
        with self.subTest(reason="checkout"), self.assertRaisesRegex(RuntimeError, "commit"):
            replay_original(segment, pin)

    def test_non_segment_and_mutable_rows_are_not_capture_inputs(self):
        pin = self.release(self.fixture.good)
        segment = capture_synthetic_segment(pin, 1, [])
        for bad in (segment.observations, replace(segment, observations=[])):
            with self.subTest(bad=bad), self.assertRaisesRegex(TypeError, "CapturedSegment"):
                replay_original(bad, pin)

    def test_unknown_schema_and_display_rows_are_not_decision_inputs(self):
        pin = self.release(self.fixture.good)
        segment = capture_synthetic_segment(pin, 1, [(Fraction(0), 0)])
        obs, = segment.observations
        # A future capture can have the same fields and a different schema discriminator.
        unknown = replace(obs)
        object.__setattr__(unknown, "schema", "chalkcut.decision-step.v2")
        with self.assertRaisesRegex(ValueError, "schema"):
            replay_original(replace(segment, observations=(unknown,)), pin)
        display, = replay((obs,))
        with self.assertRaisesRegex(TypeError, "Observation"):
            replay_original(replace(segment, observations=(display,)), pin)
