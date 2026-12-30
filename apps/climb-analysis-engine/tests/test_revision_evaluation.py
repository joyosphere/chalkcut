"""External, fictional EL1 corrections and scripted ER2 sessions. No human review."""
from datetime import date
from hashlib import sha256
from importlib.util import find_spec
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import test_manual_selection as el7
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import restore
from studio.feedback import Draft, research_label, review


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class RevisionEvaluationTests(unittest.TestCase):
    def setUp(self):
        # Two real admission checks on private test commits, with scripted steps only.
        self.pins = el7.ManualSelectionTests()
        self.pins.setUp()
        self.addCleanup(self.pins.doCleanups)
        self.lab = self.pins.lab
        self.pin = self.pins.candidate
        self.er = self.pins.er
        original = self.er.models.session

        def session(*args, **kwargs):
            value = original(*args, **kwargs)
            value.synthetic_marker = self.marker
            return value

        self.marker = 1
        self.er.models.ort.InferenceSession.side_effect = session
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.grant = dict(media="401", research_allowed=True, purpose="engine_evaluation",
                          root_id="301", until="2099-12-31")
        self.src = dict(session="101", parent_source="201", split="dev", blind=False,
                        first_us=0, last_us=3_400_000,
                        **{k: v for k, v in self.grant.items() if k != "media"})
        self.draft = Draft("401", "attempt", 0, 2_900_000, prediction_seen=False)
        self.parent = self.record(None, 2_900_000)
        self.unknown = self.record(self.parent, 3_000_000)
        self.confirmed = self.record(self.unknown, 3_000_000, owner="81")

    def record(self, parent, end, *, owner=None, seen=False):
        # Explicit fictional attestations, not derived from either pin's output.
        label = research_label(review(self.draft, reviewer="501" if owner is None else "502",
                                      human_reviewed=True, kind="attempt", start_us=0,
                                      end_us=end, prediction_seen=seen),
                               root_id="301", permission=self.grant)
        if owner is not None:
            label.update(ownership="confirmed", owner=owner)
        return self.store.append({"401": self.src}, {"601": label}, parent)

    def compare(self, revision):
        return self.lab.evaluate_revision(self.pin, self.root, revision)

    def test_exact_revision_current_execution_and_manual_session_transition(self):
        first = self.lab.open_session()
        run = self.compare(self.unknown)

        def history(r):
            return restore(r.history, sha256(r.history).hexdigest())

        self.assertEqual(history(run)["revision"], self.unknown)
        self.assertEqual(history(run)["candidate"]["result"]["matched"], 1)
        self.assertEqual(run.candidate.ownership.unknown_assigned, 1)
        with self.assertRaises(ValueError):
            self.lab.select(run)
        good = self.compare(self.confirmed)
        self.assertEqual(self.store.load(self.confirmed)["parent"], self.unknown)
        self.assertEqual(history(good)["revision"], self.confirmed)
        self.assertEqual(history(good)["baseline"]["release"], first.input_sha256)
        self.assertEqual(history(good)["baseline"]["result"]["missed"], 1)
        self.assertEqual(good.baseline.ownership.predictions, 0)
        self.assertEqual(good.candidate.owners, (("1", "81"),))
        self.assertEqual(good.candidate.ownership.verified_correct, 1)
        self.marker = 2
        bad = self.compare(self.confirmed)
        self.assertEqual((good.history, good.candidate.cuts), (bad.history, bad.candidate.cuts))
        self.assertTrue(bad.candidate.ownership.wrong_owner_veto)
        for forged in (bad, good, good.history, history(good)["candidate"]["release"],
                       bad._replace(candidate=good.candidate)):
            with self.assertRaises(ValueError):
                self.lab.select(forged)
        self.marker = 1
        current = self.compare(self.confirmed)
        self.assertEqual(self.lab.open_session().input_sha256, first.input_sha256)
        self.lab.select(current)
        second = self.lab.open_session()
        self.assertEqual(second.input_sha256, history(current)["candidate"]["release"])
        self.assertNotEqual(first.input_sha256, second.input_sha256)
        self.lab.rollback()
        self.assertEqual(self.lab.open_session().input_sha256, first.input_sha256)
        self.assertEqual(second.input_sha256, history(current)["candidate"]["release"])

    def test_both_pins_emit_their_own_cuts_and_observations(self):
        # A second comparison with a nonempty baseline distinguishes scoring one side twice.
        first = self.compare(self.confirmed)
        self.lab.select(first)
        step = el7.STEP.replace("end=3.0", "end=2.9").replace("marker=marker", "marker=2")
        self.er.path.write_bytes(self.er.good + step.encode())
        self.er.git("add", ".")
        self.er.git("commit", "-qm", "shorter scripted candidate")
        self.pin = self.er.git("rev-parse", "HEAD") + ":" + self.er.session
        run = self.compare(self.record(self.confirmed, 2_900_000, owner="81"))
        self.assertEqual((run.baseline.cuts[0].end_us, run.candidate.cuts[0].end_us),
                         (3_000_000, 2_900_000))
        self.assertEqual((run.baseline.owners, run.candidate.owners), ((("1", "81"),), (("1", "82"),)))
        self.assertEqual(run.baseline.ownership.unmatched_assigned, 1)
        self.assertTrue(run.candidate.ownership.wrong_owner_veto)

    def test_invalid_correction_clears_current_choice_before_inference(self):
        exposed = self.record(self.confirmed, 3_000_000, owner="81", seen=True)
        manifest = self.store.load(self.confirmed)
        manifest["labels"]["601"]["human_reviewed"] = False
        raw = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
        unreviewed = sha256(raw).hexdigest()
        (self.root / unreviewed).write_bytes(raw)
        for invalid in (self.parent, exposed, unreviewed, "f" * 64):
            pending = self.compare(self.confirmed)
            with self.subTest(invalid=invalid), patch.object(
                    self.er.models.ort, "InferenceSession", side_effect=AssertionError("ran invalid input")):
                with self.assertRaises((ValueError, FileNotFoundError)):
                    self.compare(invalid)
                with self.assertRaises(ValueError):
                    self.lab.select(pending)

    def test_wrong_scene_or_expired_authorization_never_runs(self):
        for changes in (dict(first_us=-1), dict(last_us=3_500_000), dict(parent_source="999"),
                        dict(session="999"), dict(root_id="999"), dict(until="2020-01-01")):
            with self.subTest(changes=changes):
                manifest = self.store.load(self.confirmed)
                source = dict(self.src, **changes)
                with patch("engine_lab.dataset.date", wraps=date) as clock:
                    clock.today.return_value = date(2019, 1, 1)
                    parent = self.store.append({"401": source}, manifest["labels"])
                    revision = self.store.append({"401": source}, manifest["labels"], parent)
                with patch.object(self.er.models.ort, "InferenceSession", side_effect=AssertionError("ran invalid input")):
                    with self.assertRaises(ValueError):
                        self.compare(revision)

    def test_legacy_and_external_evaluations_share_one_pending_choice(self):
        external = self.compare(self.confirmed)
        legacy = self.lab.evaluate(self.pin)
        with self.assertRaises(ValueError):
            self.lab.select(external)
        current = self.compare(self.confirmed)
        with self.assertRaises(ValueError):
            self.lab.select(legacy)
        with self.assertRaises(ValueError):
            self.lab.select(current._replace())
        self.lab.select(current)

    def test_expired_pending_permission_cannot_switch_sessions(self):
        first = self.lab.open_session().input_sha256
        run = self.compare(self.confirmed)
        with patch("engine_lab.manual_selection.date", wraps=date) as clock:
            clock.today.return_value = date(2100, 1, 1)
            with self.assertRaises(ValueError):
                self.lab.select(run)
        self.assertEqual(self.lab.open_session().input_sha256, first)
