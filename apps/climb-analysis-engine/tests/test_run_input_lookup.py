"""Exercise the real input verifier with synthetic model bytes and fake sessions."""
from hashlib import sha256
from importlib.util import find_spec
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import export
from engine_lab.run_input_lookup import lookup
from studio.input_release import select_release
from test_dataset import source, label
import test_field_detector_input as models


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class RunInputLookupTests(unittest.TestCase):
    def setUp(self):
        fixture = self.fixture = models.LocalModelTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.pinned_input()
        self.commit = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=Path(__file__).parent, text=True).strip()
        self.baseline = self.approved()
        self.original = fixture.det.read_bytes()
        fixture.det.write_bytes(self.original[:-1] + b"B")
        self.enterContext(patch.dict(os.environ, fixture.pin()))
        self.candidate = self.approved()
        store = DatasetRevision(fixture.root)
        rev = store.append({"401": source()}, {"601": label()})
        self.raw = export(store, rev, baseline=(self.baseline[1], [Cut("701", "401", 198, 303)]),
                          candidate=(self.candidate[1], []), start_tolerance_us=2, end_tolerance_us=3)
        self.run_id = sha256(self.raw).hexdigest()

    def approved(self):
        pin = self.commit + ":" + models.engine.Engine().session_sha256
        return pin, select_release(pin).create().input_sha256

    def test_only_matching_role_is_read(self):
        self.assertEqual(lookup(self.raw, self.run_id, "candidate", self.candidate[0])["matched"], 0)
        with self.assertRaisesRegex(ValueError, "baseline"):
            lookup(self.raw, self.run_id, "baseline", self.candidate[0])
        self.fixture.det.write_bytes(self.original)
        with patch.dict(os.environ, self.fixture.pin()):
            self.assertEqual(lookup(self.raw, self.run_id, "baseline", self.baseline[0])["matched"], 1)
            with self.assertRaisesRegex(ValueError, "candidate"):
                lookup(self.raw, self.run_id, "candidate", self.baseline[0])

    def test_wrong_record_or_unavailable_session_cannot_return_scores(self):
        other = self.raw.replace(b'"matched":1', b'"matched":2')
        with self.assertRaisesRegex(ValueError, "run digest mismatch"):
            lookup(other, self.run_id, "candidate", self.candidate[0])
        with self.assertRaisesRegex(RuntimeError, "session"):
            lookup(self.raw, self.run_id, "baseline", self.baseline[0])

    def test_non_role_is_not_a_lookup(self):
        with self.assertRaisesRegex(ValueError, "role"):
            lookup(self.raw, self.run_id, "policy", self.candidate[0])
