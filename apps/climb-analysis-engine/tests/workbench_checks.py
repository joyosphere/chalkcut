import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from engine_lab.dataset import DatasetRevision


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        from test_dataset import source, label

        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.labels = {"601": label(), "602": label(kind="no_climb", start_us=[500, 500],
                                                   end_us=[800, 800])}
        self.sources = {"401": source()}
        self.rev = self.store.append(self.sources, self.labels)
        self.cuts = [dict(id=str(i), media="401", start_us=a, end_us=b)
                     for i, a, b in [(701, 198, 303), (702, 510, 610), (703, 820, 900)]]
        self.path = self.root / "cuts.json"
        self.path.write_text(json.dumps(self.cuts))

    def run_cli(self, rev=None, tolerances=("--start-tolerance-us", "2", "--end-tolerance-us", "3"),
                owners=None, groups=False, outcomes=False):
        return subprocess.run([sys.executable, "-B", "-m", "engine_lab.workbench",
                               "--store", ".", "--revision", rev if rev is not None else self.rev,
                               "--cuts", self.path.name, *tolerances,
                               *(("--group-denominators",) if groups else ()),
                               *(("--group-outcomes",) if outcomes else ()),
                               *(("--owners", owners) if owners else ())], cwd=self.root,
                              env=os.environ | {"PYTHONPATH": str(Path(__file__).resolve().parents[1])},
                              capture_output=True, text=True)

    def rejects(self, hint, **options):
        result = self.run_cli(**options)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn(hint, result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_scores_verified_v1_and_v2(self):
        sources = {"401": self.sources["401"] | {"groups": {"person": ["801"]}}}
        for rev in [self.rev, self.store.append(sources, self.labels, holdout_axes=["person"])]:
            result = self.run_cli(rev)
            self.assertTrue(result.stdout.strip(), "missing score report")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), dict(
                revision=rev, start_tolerance_us=2, end_tolerance_us=3, matched=1, missed=0,
                false_positives=1, unscored=1, reviewed_negative_us=300, reviewed_unobservable_us=0,
                matches=[dict(cut_id="701", attempt_id="601", start_error_us=-2, end_error_us=3)]))
            self.assertEqual(result.stdout, self.run_cli(rev).stdout)
            strict = self.run_cli(rev, ("--start-tolerance-us", "1", "--end-tolerance-us", "3"))
            self.assertEqual(json.loads(strict.stdout)["missed"], 1)

    def test_group_denominators_count_unique_parent_and_reviewed_attempts(self):
        groups = {"site_wall": ["901"], "device": ["902"]}
        second = self.sources["401"] | {"session": "102", "parent_source": "201",
            "groups": {"site_wall": ["901", "903"], "device": ["902"]}}
        sources = {"401": self.sources["401"] | {"groups": groups}, "402": second}
        labels = {"601": self.labels["601"], "602": self.labels["601"] | {"media": "402"}}
        rev = self.store.append(sources, labels, holdout_axes=["site_wall", "device"])
        result = self.run_cli(rev, groups=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["group_denominators"], {
            "site_wall": {"901": {"originals": 1, "reviewed_attempts": 2},
                          "903": {"originals": 1, "reviewed_attempts": 1}},
            "device": {"902": {"originals": 1, "reviewed_attempts": 2}}})
        self.assertNotIn("group_denominators", json.loads(self.run_cli(rev).stdout))

    def test_group_denominators_empty_labels_and_v1_do_not_infer_groups(self):
        empty = self.store.append({"401": self.sources["401"] | {"groups": {"site_wall": ["901"]}}},
                                  {}, holdout_axes=["site_wall"])
        result = self.run_cli(empty, groups=True)
        self.assertEqual(json.loads(result.stdout)["group_denominators"],
                         {"site_wall": {"901": {"originals": 1, "reviewed_attempts": 0}}, "device": {}})
        legacy = self.run_cli(groups=True)
        self.assertEqual(json.loads(legacy.stdout)["group_denominators"], {"site_wall": {}, "device": {}})

    def test_group_denominators_multiple_originals_devices_and_label_kinds(self):
        from test_dataset import source

        sources = {
            "401": source(groups={"site_wall": ["901"], "device": ["902", "903"]}),
            "402": source(parent_source="202", groups={"site_wall": ["901"], "device": ["903"]}),
        }
        rev = self.store.append(sources, self.labels, holdout_axes=["site_wall", "device"])
        result = self.run_cli(rev, groups=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["group_denominators"], {
            "site_wall": {"901": {"originals": 2, "reviewed_attempts": 1}},
            "device": {"902": {"originals": 1, "reviewed_attempts": 1},
                       "903": {"originals": 2, "reviewed_attempts": 1}}})

    def test_group_outcomes_follow_matched_attempt_ids_from_label_intake(self):
        from test_dataset import source, label

        sources = {
            "401": source(groups={"device": ["901", "903"], "site_wall": ["902"]}),
            "402": source(parent_source="202", groups={"device": ["902"], "site_wall": ["902"]}),
            "403": source(parent_source="203", session="103", split="train",
                          groups={"device": ["904"], "site_wall": ["902"]}),
        }
        labels = {"601": label(ownership="confirmed", owner="81"),
                  "602": label(media="402"), "603": label(media="403", kind="no_climb", start_us=[200, 200])}
        for name, data in (("sources", sources), ("labels", labels)):
            (self.root / name).write_text(json.dumps(data))
        intake = subprocess.run([sys.executable, "-B", "-m", "engine_lab.label_intake",
                                 "--store", str(self.root), "--sources", str(self.root / "sources"),
                                 "--labels", str(self.root / "labels"), "--holdout-axes", "device"],
                                cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True)
        self.assertEqual(intake.returncode, 0, intake.stderr)
        rev = intake.stdout.strip()
        for a, b in [(1, 1), (1, 0), (0, 1)]:
            with self.subTest(first=a, second=b):
                cuts = [dict(id=str(701+i), media=str(401+i), start_us=200, end_us=300)
                        for i, present in enumerate((a, b)) if present]
                self.path.write_text(json.dumps(cuts))
                (self.root / "owners").write_text(json.dumps({cut["id"]: "82" for cut in cuts}))
                options = dict(rev=rev, owners="owners", groups=True)
                control = json.loads(self.run_cli(**options).stdout)
                self.assertNotIn("group_outcomes", control)
                self.assertEqual((control["matched"], control["missed"]), (a+b, 2-a-b))
                self.assertEqual(control["ownership"]["wrong_owner_veto"], bool(a))
                report = json.loads(self.run_cli(**options, outcomes=True).stdout)
                self.assertIn("group_outcomes", report)
                def counts(matched, missed):
                    return {"matched": matched, "missed": missed}
                self.assertEqual(report.pop("group_outcomes"), {
                    "holdout_axes": ["device"], "by_split": {
                        "dev": {"device": {"901": counts(a, 1-a), "903": counts(a, 1-a),
                                           "902": counts(b, 1-b)}, "site_wall": {"902": counts(a+b, 2-a-b)}},
                        "train": {"device": {"904": counts(0, 0)}, "site_wall": {"902": counts(0, 0)}}}})
                self.assertEqual(report, control)

    def test_group_outcomes_do_not_infer_legacy_membership(self):
        report = json.loads(self.run_cli(outcomes=True).stdout)
        self.assertIn("group_outcomes", report)
        self.assertIsNone(report["group_outcomes"])
        self.assertNotIn("group_denominators", report)

    def test_rejects_invalid_cuts(self):
        for raw, hint in [("{", "cuts:"), ("{}", "array"), ('[{}]', "fields"),
                          ('[{"id":"702","id":"701"}]', "duplicate"),
                          (json.dumps([self.cuts[0]] * 2), "duplicate cut"),
                          (json.dumps([self.cuts[0] | {"start_us": True}]), "interval"),
                          (json.dumps([self.cuts[0] | {"media": "999"}]), "unknown media")]:
            with self.subTest(raw=raw):
                self.path.write_text(raw)
                self.rejects(hint)
        self.path.unlink()
        self.rejects("cuts:")

    def test_requires_both_nonnegative_tolerances(self):
        self.rejects("--end-tolerance-us", tolerances=("--start-tolerance-us", "0"))
        self.rejects("tolerances", tolerances=("--start-tolerance-us", "-1", "--end-tolerance-us", "0"))

    def test_requires_verified_revision_and_ancestry(self):
        self.rejects("revision ID", rev="../cuts.json")
        self.rejects("revision:", rev="0" * 64)
        child = self.store.append(self.sources, self.labels, parent=self.rev)
        (self.root / self.rev).write_bytes(b"{}")
        self.rejects("digest mismatch", rev=child)

    def test_rejects_expired_permission_and_exposed_labels(self):
        manifest = self.store.load(self.rev)
        manifest["sources"]["401"]["until"] = "2000-01-01"
        raw = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
        expired = hashlib.sha256(raw).hexdigest()
        (self.root / expired).write_bytes(raw)
        self.rejects("expired", rev=expired)
        self.labels["601"]["prediction_seen"] = True
        self.rejects("prediction_seen", rev=self.store.append(self.sources, self.labels))

    def test_one_wrong_owner_vetoes_two_correct_assignments(self):
        labels = {}
        for i, cut in enumerate(self.cuts):
            labels[str(601 + i)] = self.labels["601"] | dict(
                start_us=[cut["start_us"] + 2] * 2, end_us=[cut["end_us"] - 3] * 2,
                ownership="confirmed", owner="81")
        rev = self.store.append(self.sources, labels)
        (self.root / "owners.json").write_text('{"703":"82","702":"81","701":"81"}')
        result = self.run_cli(rev, owners="owners.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report.pop("ownership"), dict(
            verified_correct=2, verified_wrong=1, verified_withheld=0, unknown_assigned=0,
            unknown_withheld=0, unmatched_assigned=0, unmatched_withheld=0, predictions=3,
            verified_assignments=3, wrong_owner_rate=1/3, wrong_owner_veto=True))
        self.assertEqual(report, json.loads(self.run_cli(rev).stdout))

    def test_unverifiable_and_withheld_are_not_verified_assignments(self):
        for ref, owner, expected in [("unknown", None, "unknown_withheld"),
                                     ("unknown", "81", "unknown_assigned"),
                                     ("confirmed", None, "verified_withheld")]:
            with self.subTest(ref=ref, owner=owner):
                self.labels["601"].update(ownership=ref, owner="81" if ref == "confirmed" else None)
                rev = self.store.append(self.sources, self.labels)
                (self.root / "owners.json").write_text(json.dumps({"701": owner, "702": "82", "703": None}))
                result = self.run_cli(rev, owners="owners.json")
                self.assertEqual(result.returncode, 0, result.stderr)
                score = json.loads(result.stdout)["ownership"]
                self.assertEqual((score[expected], score["unmatched_assigned"], score["unmatched_withheld"]),
                                 (1, 1, 1))
                self.assertEqual(score["verified_assignments"], 0)
                self.assertIsNone(score["wrong_owner_rate"])
                self.assertIs(score["wrong_owner_veto"], False)

    def test_invalid_owner_file_never_emits_partial_report(self):
        for raw, hint in [('{', 'owners:'), ('[]', 'object'), ('{}', 'missing cut'),
                          ('{"701":null,"701":"81"}', 'duplicate'), ('{"704":null}', 'unknown cut'),
                          ('{"701":false}', 'local pseudonym')]:
            with self.subTest(raw=raw):
                (self.root / "owners.json").write_text(raw)
                self.rejects(hint, owners="owners.json")
        self.rejects("owners:", owners="absent.json")
