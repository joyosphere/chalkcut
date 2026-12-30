"""Local synthetic releases: real ER2 admission, fake inference, no media or weights."""
from unittest.mock import patch
from hashlib import sha256
from importlib.util import find_spec
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import input_release_checks as fixture
from engine_lab.run_manifest import restore


# Only these test checkouts emit scripted rows. Marker 1/2 represents synthetic
# owner 81/82; changing the fake runtime output does not change timing or source.
STEP = """
    def step(self, frame, pts_seconds):
        assert frame.shape == (64, 64, 3) and not frame.any()
        marker = self.pose.session.synthetic_marker
        cut = dict(takeoff=0.0, end=3.0, start=0.0) if pts_seconds == 3.3 else None
        return frame, dict(t=pts_seconds, cut=cut, marker=marker, person=True,
                           ambiguous=False, marker_conflict=False, track_conflict=False)
"""


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class ManualSelectionTests(unittest.TestCase):
    def setUp(self):
        import numpy as np
        self.er = fixture.InputReleaseChecks()
        self.er.setUp()
        self.addCleanup(self.er.doCleanups)
        self.enterContext(patch.multiple(sys.modules["numpy"], zeros=np.zeros, uint8=np.uint8))
        from engine_lab.manual_selection import SyntheticLab
        self.baseline = self.release("baseline")
        self.lab = SyntheticLab(self.baseline)
        self.candidate = self.release("candidate")

    def release(self, name):
        step = STEP.replace("cut=cut", "cut=None") if name == "baseline" else STEP
        self.er.path.write_bytes(self.er.good + step.encode())
        self.er.git("add", ".")
        self.er.git("commit", "-qm", name)
        return self.er.git("rev-parse", "HEAD") + ":" + self.er.session

    def run_candidate(self, marker=1):
        original = self.er.models.session
        def session(*args, **kwargs):
            value = original(*args, **kwargs)
            value.synthetic_marker = marker
            return value
        self.er.models.ort.InferenceSession.side_effect = session
        return self.lab.evaluate(self.candidate)

    def test_only_manual_choice_changes_future_sessions_and_rollback_restores_baseline(self):
        first = self.lab.open_session()
        run = self.run_candidate()
        history = restore(run.history, sha256(run.history).hexdigest())
        self.assertEqual(history["baseline"]["release"], first.input_sha256)
        self.assertEqual(history["baseline"]["result"]["missed"], 1)
        self.assertEqual((history["candidate"]["result"]["matched"], run.ownership.verified_correct), (1, 1))
        self.assertEqual(self.lab.open_session().input_sha256, first.input_sha256)
        self.lab.select(run)
        second = self.lab.open_session()
        self.assertEqual(second.input_sha256, history["candidate"]["release"])
        self.assertNotEqual(first.input_sha256, second.input_sha256)
        self.lab.rollback()
        self.assertEqual(self.lab.open_session().input_sha256, first.input_sha256)
        self.assertEqual(second.input_sha256, history["candidate"]["release"])

    def test_same_timing_history_can_hide_opposite_veto_and_cannot_authorize(self):
        first = self.lab.open_session().input_sha256
        good = self.run_candidate(1)
        bad = self.run_candidate(2)
        self.assertEqual((good.cuts, good.history), (bad.cuts, bad.history))
        self.assertEqual((good.owners, bad.owners), ((("1", "81"),), (("1", "82"),)))
        self.assertEqual((good.ownership.wrong_owner_veto, bad.ownership.wrong_owner_veto), (False, True))
        for evidence in (bad, good, bad._replace(ownership=good.ownership), good.history):
            with self.subTest(evidence=type(evidence)), self.assertRaises(ValueError):
                self.lab.select(evidence)
            self.assertEqual(self.lab.open_session().input_sha256, first)

    def test_withheld_owner_is_not_verified_even_without_veto(self):
        first = self.lab.open_session().input_sha256
        run = self.run_candidate(None)
        self.assertEqual((run.ownership.verified_assignments, run.ownership.wrong_owner_veto), (0, False))
        with self.assertRaises(ValueError):
            self.lab.select(run)
        self.assertEqual(self.lab.open_session().input_sha256, first)

    def test_copy_of_eligible_result_is_not_a_local_selection(self):
        first = self.lab.open_session().input_sha256
        run = self.run_candidate()
        with self.assertRaises(ValueError):
            self.lab.select(run._replace())
        self.assertEqual(self.lab.open_session().input_sha256, first)
        self.lab.select(run)
        self.assertNotEqual(self.lab.open_session().input_sha256, first)

    def test_failed_verification_discards_pending_choice_without_switching(self):
        first = self.lab.open_session().input_sha256
        run = self.run_candidate()
        with self.assertRaises(RuntimeError):
            self.lab.evaluate(self.candidate[:41] + "0"*64)
        with self.assertRaises(ValueError):
            self.lab.select(run)
        self.assertEqual(self.lab.open_session().input_sha256, first)

    def test_rollback_verifies_previous_source_before_changing_selection(self):
        self.lab.select(self.run_candidate())
        current = self.lab.open_session().input_sha256
        pose = self.er.models.pose
        original = pose.read_bytes()
        pose.write_bytes(original + b"x")
        with self.assertRaises((ValueError, RuntimeError)):
            self.lab.rollback()
        pose.write_bytes(original)
        self.assertEqual(self.lab.open_session().input_sha256, current)
        self.lab.rollback()
        self.assertNotEqual(self.lab.open_session().input_sha256, current)
