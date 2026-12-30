import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from engine_lab.dataset import DatasetRevision


class LabelIntakeTests(unittest.TestCase):
    def setUp(self):
        from test_dataset import label, source

        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root / "store")
        self.store.root.mkdir()
        self.sources = {"401": source()}
        self.labels = {"601": label()}

    def run_cli(self, *args, sources=None, labels=None):
        paths = []
        for name, raw, default in [("sources", sources, self.sources), ("labels", labels, self.labels)]:
            path = self.root / (name + ".json")
            path.write_text(json.dumps(default) if raw is None else raw, encoding="utf-8")
            paths.extend(["--" + name, str(path)])
        return subprocess.run([sys.executable, "-B", "-m", "engine_lab.label_intake",
                               "--store", str(self.store.root), *paths, *args],
                              cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True)

    def record(self, *args):
        result = self.run_cli(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, r"\A[0-9a-f]{64}\n\Z")
        return result.stdout.strip()

    def rejects(self, hint, *args, **raw):
        before = {f.name: f.read_bytes() for f in self.store.root.iterdir()}
        result = self.run_cli(*args, **raw)
        self.assertEqual((result.returncode, result.stdout), (2, ""), result.stderr)
        self.assertIn(hint, result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual({f.name: f.read_bytes() for f in self.store.root.iterdir()}, before)

    def test_records_canonical_snapshot_and_correction(self):
        first = self.record()
        self.assertEqual(self.store.load(first), dict(schema=1, parent=None, sources=self.sources,
                                                     labels=self.labels))
        self.assertEqual(self.record(), first)
        self.labels["601"]["start_us"] = [202, 208]
        child = self.record("--parent", first)
        self.assertEqual(self.store.load(child)["parent"], first)
        self.assertEqual(self.store.load(first)["labels"]["601"]["start_us"], [200, 220])
        self.sources["401"]["session"] = "901"
        self.rejects("source reassigned", "--parent", first)

    def test_v2_group_split_evidence(self):
        self.sources["401"]["groups"] = {"person": ["801"]}
        rev = self.record("--holdout-axes", "person")
        self.assertEqual(self.store.load(rev)["holdout_axes"], ["person"])
        self.sources["402"] = self.sources["401"] | dict(session="102", parent_source="202",
                                                         split="holdout", blind=True)
        self.rejects("shared group crosses splits", "--holdout-axes", "person")

    def test_rejects_unreviewed_exposed_or_unpermitted_inputs(self):
        for changes, hint in [({"research_allowed": False}, "permission"),
                              ({"until": "2000-01-01"}, "expired"),
                              ({"blind": True}, "blind assignment")]:
            with self.subTest(changes=changes):
                self.rejects(hint, sources=json.dumps({"401": self.sources["401"] | changes}))
        for changes, hint in [({"human_reviewed": False}, "review"), ({"prediction_seen": True}, "independent"),
                              ({"prediction_seen": 0}, "independent"), ({"media": "402"}, "unknown media")]:
            with self.subTest(changes=changes):
                self.rejects(hint, labels=json.dumps({"601": self.labels["601"] | changes}))

    def test_rejects_ambiguous_or_malformed_input(self):
        self.rejects("duplicate JSON field", sources='{"401":{},"401":{}}')
        self.rejects("duplicate JSON field", labels='{"601":{"prediction_seen":true,"prediction_seen":false}}')
        self.rejects("nonempty", labels="{}")
        self.rejects("source and label maps", sources="[]")
        self.rejects("Expecting", labels="{")
