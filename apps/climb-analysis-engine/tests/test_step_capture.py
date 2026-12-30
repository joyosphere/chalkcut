"""Exercise the decision call, never a display-row reconstruction or a media store."""
from fractions import Fraction
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.decision_replay import replay
from engine_lab.step_capture import capture_synthetic_segment
from studio import input_release
from studio.engine import Decision, MAX_OBSERVATION_GAP


def flags(i):
    return dict(shins=[False, i == 13], thighs=[i == 14, False],
                low=[i == 14, i == 13], valid=i != 16, reset=i == 17,
                reliable_bilateral=12 <= i < 14, terminal_edge_contact=i == 14)


def calls():
    for i in range(18):
        feet = ("UP", "UP") if i < 12 else ("DOWN", "DOWN") if i < 15 else ("GUARD", "UP")
        yield Fraction(1, 3) + Fraction(i, 4), (feet, flags(i))


class SyntheticField:
    input_sha256 = "a" * 64

    def __init__(self, rows):
        self.rows = rows
        self.decision = Decision()

    def step(self, sample, t):
        feet, kw = sample
        self.rows.append(self.decision.step(t, *feet, **kw))
        return None, {"display": "not decision evidence"}


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.rows = []
        source = input_release.InputSource(lambda: SyntheticField(self.rows), None, MAX_OBSERVATION_GAP)
        self.loader = self.enterContext(patch.object(input_release, "select_release", return_value=source))

    def test_captures_all_arguments_and_matches_every_direct_row(self):
        samples = list(calls())
        direct = Decision()
        expected = tuple(direct.step(t, *feet, **kw) for t, (feet, kw) in samples)
        self.assertIsNotNone(expected[14]["cut"])
        segment = capture_synthetic_segment("pin", 7, samples)
        self.assertIsNotNone(segment, "no segment was captured")
        self.loader.assert_called_once_with("pin")
        self.assertEqual((segment.input_sha256, segment.segment_id), ("a" * 64, 7))
        self.assertEqual(tuple(self.rows), expected)
        self.assertEqual(replay(segment.observations), expected)
        self.assertEqual(len(segment.observations), len(samples))
        for obs, (t, (feet, kw)) in zip(segment.observations, samples):
            self.assertIs(type(obs.t), Fraction)
            self.assertEqual((obs.t, obs.left, obs.right), (t, *feet))
            for key, value in kw.items():
                self.assertEqual(getattr(obs, key), tuple(value) if isinstance(value, list) else value)
        samples[13][1][1]["low"].clear()
        self.assertEqual(segment.observations[13].low, (False, True))

    def test_interrupt_restarts_input_and_rejects_gap_inside_segment(self):
        active = list(calls())[:12]
        first = capture_synthetic_segment("pin", 1, active)
        t, sample = active[-1]
        with self.assertRaisesRegex(ValueError, "segment"):
            capture_synthetic_segment("pin", 2, [*active, (t + 1, sample)])
        restart = capture_synthetic_segment("pin", 3, [(active[0][0], sample)])
        self.assertEqual(replay(first.observations)[-1]["state"], "CLIMBING")
        self.assertEqual(replay(restart.observations)[0]["state"], "TRANSITION")
        self.assertNotEqual(first.segment_id, restart.segment_id)

    def test_segment_identifier_must_not_carry_arbitrary_metadata(self):
        for value in (-1, True, "local/path"):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "segment"):
                capture_synthetic_segment("pin", value, [])
        self.loader.assert_not_called()

    def test_frame_cannot_silently_lose_its_decision_call(self):
        with patch.object(SyntheticField, "step", return_value=(None, {"display": "unknown"})):
            with self.assertRaisesRegex(ValueError, "one decision"):
                capture_synthetic_segment("pin", 0, calls())

    def test_research_label_permission_never_enables_a_trace_sink(self):
        from contextlib import chdir
        from tempfile import TemporaryDirectory
        from studio.feedback import Draft, research_label, review

        revised = review(Draft("401", "attempt", 10, 20, False), human_reviewed=True,
                         reviewer="501", kind="attempt", start_us=10, end_us=20, prediction_seen=False)
        permission = dict(media="401", root_id="301", research_allowed=True,
                          purpose="engine_evaluation", until="2099-12-31")
        with TemporaryDirectory() as root, chdir(root):
            for grant in (None, permission):
                if grant is None:
                    with self.assertRaises(ValueError):
                        research_label(revised, root_id="301")
                else:
                    self.assertEqual(research_label(revised, root_id="301", permission=grant)["media"], "401")
                with self.assertRaises(TypeError):
                    capture_synthetic_segment("pin", 1, calls(), permission=grant, sink=Path(root))
                segment = capture_synthetic_segment("pin", 1, calls())
                self.assertEqual(len(segment.observations), 18)
                self.assertEqual(list(Path(root).iterdir()), [])


class VerifiedFrameTests(unittest.TestCase):
    def test_verified_synthetic_frames_match_every_unwrapped_decision_row(self):
        import subprocess
        from copy import deepcopy
        import test_field_detector_input as models
        import test_field_frame_step as frames
        if models.onnx is None or frames.cv2 is None:
            self.skipTest("requires ONNX parser and synthetic pixel dependencies")
        # Existing fixtures supply only synthetic pixels, joints, graph bytes and fake sessions.
        geometry = frames.FrameStepTests()
        geometry.setUp()
        self.addCleanup(geometry.doCleanups)
        fixture = models.LocalModelTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.pinned_input()
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=Path(__file__).parent,
                                         text=True).strip()
        pin = commit + ":" + models.engine.Engine().session_sha256
        select = input_release.select_release

        def admitted(actual_pin):
            source = select(actual_pin)

            def create():
                field = source.create()
                field.cv, field.np = frames.cv2, frames.np
                field.detect, field.pose, field.tags = geometry.field.detect, geometry.field.pose, geometry.field.tags
                field.line, field.scan = frames.np.full(360, 448.), 100.
                return field

            return input_release.InputSource(create, source.valid_ids, source.max_gap)

        def samples():
            # create() saw the synthetic session modules; only the step sees real pixel operations.
            with patch.dict(sys.modules, numpy=frames.np, cv2=frames.cv2):
                for i in range(16):
                    geometry.xy[0, [15, 16, 17, 18, 19, 20, 21, 22], 1] = 50 if i < 12 else 80
                    yield Fraction(1, 3) + Fraction(i, 4), geometry.frame

        field = admitted(pin).create()
        expected = []
        direct = field.decision.step

        def observe(*args, **kw):
            row = direct(*args, **kw)
            expected.append(deepcopy(row))  # Before Engine adds display fields to this same dict.
            return row

        field.decision.step = observe
        for t, frame in samples():
            field.step(frame, t)
        self.assertIsNotNone(expected[-2]["cut"])
        with patch.object(input_release, "select_release", side_effect=admitted):
            with self.assertRaisesRegex(RuntimeError, "session"):
                capture_synthetic_segment(commit + ":" + "0"*64, 10, self.fail_if_read())
            result = capture_synthetic_segment(pin, 9, samples())
        self.assertEqual(result.input_sha256, field.input_sha256)
        self.assertEqual(replay(result.observations), tuple(expected))

    @staticmethod
    def fail_if_read():
        raise AssertionError("unverified input was consumed")
        yield
