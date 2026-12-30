"""Offline operator rehearsal. The second reviewer and both engines are fictional."""
from hashlib import sha256
from importlib.util import find_spec
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import test_manual_selection as pins
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import restore
from studio.feedback import Draft, research_label, review


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class PublicFeedbackLoopTests(unittest.TestCase):
    def test_independent_correction_controls_only_future_lab_sessions(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        store = DatasetRevision(root / "revisions")
        store.root.mkdir()
        grant = dict(media="401", root_id="301", purpose="engine_evaluation",
                     until="2099-12-31", research_allowed=True)
        sources = {"401": dict(session="101", parent_source="201", split="dev", blind=False,
                               first_us=0, last_us=3_400_000,
                               **{k: v for k, v in grant.items() if k != "media"})}
        draft = Draft("401", "attempt", 0, 2_900_000, prediction_seen=False)
        timing = review(draft, reviewer="501", human_reviewed=True, kind=draft.kind,
                        start_us=0, end_us=draft.end_us, prediction_seen=False)

        def admit(permission, feedback=timing, previous=None):
            label = research_label(feedback, root_id="301", permission=permission)
            return store.append(sources, {"601": label}, previous)

        with self.assertRaisesRegex(ValueError, "matching research permission"):
            admit(dict(grant, research_allowed=False))
        self.assertEqual(list(store.root.iterdir()), [])
        parent = admit(grant)

        corrected = review(draft, reviewer="501", human_reviewed=True, kind=draft.kind,
                           start_us=0, end_us=3_000_000, prediction_seen=False)
        unknown = admit(grant, corrected, parent)
        self.assertEqual(store.load(unknown)["parent"], parent)

        # A separate reviewer's complete intake document, before opening any lab session.
        # Never edit the timing review's unknown owner or derive truth from a cut.
        path = root / "labels.json"
        (root / "sources.json").write_text(json.dumps(sources))

        def correct(reviewed):
            label = dict(media="401", kind="attempt", reviewer="502", human_reviewed=reviewed,
                         prediction_seen=False, start_us=[0, 0], end_us=[3_000_000, 3_000_000],
                         ownership="confirmed", owner="81")
            path.write_text(json.dumps({"601": label}))
            command = [sys.executable, "-B", "-m", "engine_lab.label_intake",
                       "--store", str(store.root), "--sources", str(root / "sources.json"),
                       "--labels", str(path), "--parent", unknown]
            return subprocess.run(command, cwd=Path(__file__).resolve().parents[1],
                                  capture_output=True, text=True)

        refused = correct(False)
        self.assertEqual((refused.returncode, refused.stdout), (2, ""))
        self.assertIn("error: review", refused.stderr)
        self.assertEqual({p.name for p in store.root.iterdir()}, {parent, unknown})
        issued = correct(True)
        self.assertEqual(issued.returncode, 0, issued.stderr)
        child = issued.stdout.strip()
        self.assertEqual(store.load(child)["parent"], unknown)
        original = store.load(parent)["labels"]["601"]
        self.assertEqual((original["end_us"], original["ownership"]), ([2_900_000] * 2, "unknown"))

        fixture = pins.ManualSelectionTests()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()  # Real Git admission for both releases, scripted frame steps.
        lab = fixture.lab
        first = lab.open_session()
        first_pin = first.input_sha256

        def compare(marker, revision=child):
            def session(*args, **kwargs):
                value = fixture.er.models.session(*args, **kwargs)
                value.synthetic_marker = marker
                return value

            fixture.er.models.ort.InferenceSession.side_effect = session
            run = lab.evaluate_revision(fixture.candidate, store.root, revision)
            history = restore(run.history, sha256(run.history).hexdigest())
            self.assertEqual((history["revision"], history["baseline"]["release"]), (revision, first_pin))
            self.assertEqual((history["baseline"]["result"]["missed"],
                              history["candidate"]["result"]["matched"]), (1, 1))
            return run, history["candidate"]["release"]

        unverified, _ = compare(1, unknown)
        self.assertEqual((unverified.ownership.unknown_assigned, unverified.ownership.wrong_owner_veto),
                         (1, False))
        with self.assertRaisesRegex(ValueError, "wrong or unverified"):
            lab.select(unverified)
        wrong, wrong_pin = compare(2)
        self.assertTrue(wrong.ownership.wrong_owner_veto)
        with self.assertRaisesRegex(ValueError, "wrong or unverified"):
            lab.select(wrong)
        good, candidate_pin = compare(1)
        self.assertEqual((good.history, candidate_pin), (wrong.history, wrong_pin))
        self.assertEqual(good.ownership.verified_correct, 1)
        self.assertNotEqual(candidate_pin, first_pin)
        self.assertEqual(lab.open_session().input_sha256, first_pin)
        lab.select(good)
        second = lab.open_session()
        self.assertEqual((first.input_sha256, second.input_sha256), (first_pin, candidate_pin))
        lab.rollback()
        self.assertEqual((first.input_sha256, second.input_sha256, lab.open_session().input_sha256),
                         (first_pin, candidate_pin, first_pin))
