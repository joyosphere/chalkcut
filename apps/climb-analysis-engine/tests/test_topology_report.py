import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from test_dataset import DatasetRevision, label, source
from engine_lab import topology_report


class TopologyReportTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.sources = {"401": source(groups={"person": ["81"]})}
        self.labels = {str(i): label(start_us=[a, a], end_us=[b, b]) for i, a, b in
                       [(1, 100, 200), (2, 300, 340), (3, 350, 390), (4, 500, 600)]}
        self.rev = self.store.append(self.sources, self.labels, holdout_axes=["person"])
        self.cuts = [dict(id=str(i), media="401", start_us=a, end_us=b) for i, a, b in
                     [(11, 100, 150), (12, 150, 200), (13, 300, 390),
                      (14, 500, 600), (15, 510, 590), (16, 710, 720)]]
        self.path = self.root / "cuts.json"
        self.path.write_text(json.dumps(self.cuts))

    def args(self):
        return ["--store", str(self.root), "--revision", self.rev, "--cuts", str(self.path),
                "--start-tolerance-us", "0", "--end-tolerance-us", "0"]

    def run_cli(self):
        return subprocess.run([sys.executable, "-B", "-m", "engine_lab.topology_report", *self.args()],
                              cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True)

    def report(self):
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.strip(), "missing topology report")
        return json.loads(result.stdout)

    def test_components_and_zero_exposure(self):
        report = self.report()
        self.assertEqual(report["revision"], self.rev)
        self.assertEqual((report["start_tolerance_us"], report["end_tolerance_us"]), (0, 0))
        self.assertEqual(report["by_media"], {"401": {
            "splits": [dict(attempt_ids=["1"], cut_ids=["11", "12"])],
            "merges": [dict(attempt_ids=["2", "3"], cut_ids=["13"])],
            "ambiguous": [dict(attempt_ids=["4"], cut_ids=["14", "15"])]}})
        self.assertEqual(report["reviewed_negative_us"], 0)
        self.assertIsNone(report["false_positives_per_negative_hour"])

    def test_positive_exposure_rate(self):
        self.labels["5"] = label(kind="no_climb", start_us=[700]*2, end_us=[900]*2)
        self.rev = self.store.append({"401": source()}, self.labels)
        report = self.report()
        self.assertEqual((report["false_positives"], report["reviewed_negative_us"],
                          report["false_positives_per_negative_hour"]), (1, 200, 18_000_000))

    def rejects(self, reason):
        result = self.run_cli()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn(reason, result.stderr)

    def test_untrusted_inputs_emit_no_report(self):
        self.path.write_text("[{}]")
        self.rejects("fields")
        self.labels["1"]["prediction_seen"] = True
        self.rev = self.store.append({"401": source()}, self.labels)
        self.rejects("prediction_seen")
        manifest = self.store.load(self.rev)
        manifest["sources"]["401"]["until"] = "2000-01-01"
        raw = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
        self.rev = hashlib.sha256(raw).hexdigest()
        (self.root / self.rev).write_bytes(raw)
        self.rejects("expired")
        (self.root / self.rev).write_bytes(b"{}")
        self.rejects("digest mismatch")

    def test_disagreement_emits_no_report(self):
        from engine_lab.evaluation_summary import summarize

        def divergent(*args, **kwargs):
            return summarize(*args, **kwargs)._replace(unscored=999)

        output = io.StringIO()
        with patch.object(sys, "argv", ["report", *self.args()]), \
             patch.object(topology_report, "summarize", divergent), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()) as errors:
            with self.assertRaises(SystemExit) as stopped:
                topology_report.main()
        self.assertEqual(stopped.exception.code, 2)
        self.assertEqual(output.getvalue(), "")
        self.assertIn("inconsistent", errors.getvalue())
