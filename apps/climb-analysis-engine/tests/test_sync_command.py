import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import export
from test_dataset import source


class SyncCommandTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        store = DatasetRevision(self.root)
        rev = store.append({"401": source(), "402": source()}, {})
        a = [Cut("3", "402", 200, 400), Cut("1", "401", 200, 300)]
        b = [Cut("1", "401", 200, 300), Cut("2", "401", 300, 400)]
        raw = export(store, rev, baseline=("a" * 64, a), candidate=("b" * 64, b),
                     start_tolerance_us=0, end_tolerance_us=0)
        self.pin = hashlib.sha256(raw).hexdigest()
        (self.root / "run").write_bytes(raw)
        for name, rows in (("baseline", a), ("candidate", b)):
            (self.root / name).write_text(json.dumps([row._asdict() for row in rows]))

    def snapshot(self):
        return {p: p.read_bytes() for p in self.root.iterdir()}

    def command(self, **changes):
        args = {"store": self.root, "run": self.root / "run", "run-id": self.pin,
                "media": "401", "at-us": 200, "baseline": self.root / "baseline",
                "candidate": self.root / "candidate"} | changes
        flags = [s for k, v in args.items() if v is not None for s in ("--" + k, str(v))]
        before = self.snapshot()
        result = subprocess.run([sys.executable, "-B", "-m", "engine_lab.sync_command", *flags],
                                cwd=ENGINE, capture_output=True, text=True)
        self.assertEqual(self.snapshot(), before)
        return result

    def test_queries_both_roles_at_original_boundaries(self):
        for at, a, b in [(100, [], []), (200, ["1"], ["1"]), (300, [], ["2"]),
                         (400, [], []), (1000, [], [])]:
            with self.subTest(at=at):
                p = self.command(**{"at-us": at})
                self.assertEqual(p.returncode, 0, p.stderr)
                self.assertTrue(p.stdout.strip(), "expected a saved-cut report")
                self.assertEqual(json.loads(p.stdout), {"baseline": a, "candidate": b})

    def test_unavailable_role_is_not_empty(self):
        p = self.command(baseline=None, **{"at-us": 100})
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertTrue(p.stdout.strip(), "expected a saved-cut report")
        self.assertEqual(json.loads(p.stdout), {"baseline": None, "candidate": []})

    def test_rejects_unverified_or_invalid_inputs_without_output(self):
        malformed = self.root / "bad"
        malformed.write_text('[{"id":"1","id":"2"}]')
        for changes, message in [
            ({"run-id": "0" * 64}, "run digest mismatch"),
            ({"candidate": self.root / "baseline"}, "candidate cuts"),
            ({"baseline": malformed}, "duplicate JSON field"),
            ({"baseline": self.root / "missing"}, "missing"),
            ({"at-us": 99}, "original time"), ({"at-us": "200.0"}, "invalid int"),
            ({"media": "403"}, "unknown media"),
        ]:
            with self.subTest(changes=changes):
                p = self.command(**changes)
                self.assertEqual(p.returncode, 2)
                self.assertEqual(p.stdout, "")
                self.assertIn(message, p.stderr)
