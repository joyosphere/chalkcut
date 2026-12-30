import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import export, restore
from test_dataset import source, label


def pin(raw):
    return hashlib.sha256(raw).hexdigest()


class RunManifestTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.rev = self.store.append({"401": source()}, {"601": label()})
        self.opts = dict(baseline=("a" * 64, [Cut("701", "401", 198, 303)]),
                         candidate=("b" * 64, []), start_tolerance_us=2, end_tolerance_us=3)

    def record(self, **changes):
        return export(self.store, self.rev, **(self.opts | changes))

    def test_restore_two_historical_scores_without_original_inputs(self):
        raw = self.record()
        self.assertIsInstance(raw, bytes, "missing portable run record")
        # Golden SHA-256 of the canonical v1 fixture from 9f9154cd.
        self.assertEqual(pin(raw), "cc7cbdc2e489f17bc7da6618b66a3042f696f359a4d293e7bd0c18060518b7d5")
        self.assertEqual(self.record(), raw)
        saved = self.root / "run.json"
        saved.write_bytes(raw)
        expected = pin(raw)
        (self.root / self.rev).unlink()
        run = restore(saved.read_bytes(), expected)
        self.assertEqual(run["revision"], self.rev)
        self.assertEqual(run["policy"], {"start_tolerance_us": 2, "end_tolerance_us": 3})
        for role, release, cuts, matched, missed in [
                ("baseline", "a" * 64, b'[{"end_us":303,"id":"701","media":"401","start_us":198}]', 1, 0),
                ("candidate", "b" * 64, b'[]', 0, 1)]:
            self.assertEqual(run[role], dict(release=release, cuts=pin(cuts), result=dict(
                matched=matched, missed=missed, unscored=0, false_positives=0, reviewed_negative_us=0)))
        self.assertEqual(set(run), {"schema", "revision", "policy", "baseline", "candidate"})
        for private in (b'"401"', b'"701"', b'"owner"', b'"reviewer"', b'"matches"'):
            self.assertNotIn(private, raw)

    def test_v2_restores_reviewed_unobservable_time_without_revision(self):
        for duration in (20, 70, 0):
            with self.subTest(duration=duration):
                labels = {"601": label(ownership="confirmed", owner="809"),
                          "602": label(kind="no_climb", start_us=[500, 500], end_us=[560, 560])}
                if duration:
                    labels["603"] = label(kind="unobservable", start_us=[400, 400],
                                          end_us=[400 + duration, 400 + duration])
                self.rev = self.store.append({"401": source()}, labels)
                v1_raw = self.record()
                raw = self.record(version=2)
                expected_id = pin(raw)
                saved = self.root / f"run-{duration}.json"
                saved.write_bytes(raw)
                (self.root / self.rev).unlink()
                v1 = restore(v1_raw, pin(v1_raw))
                run = restore(saved.read_bytes(), expected_id)
                for role in ("baseline", "candidate"):
                    self.assertNotIn("reviewed_unobservable_us", v1[role]["result"])
                    self.assertEqual(run[role]["result"].get("reviewed_unobservable_us"), duration)
                    v1[role]["result"]["reviewed_unobservable_us"] = duration
                self.assertEqual(run, v1 | {"schema": "chalkcut.timing-comparison.v2"})
                for private in (b'"401"', b'"601"', b'"809"', b'"start_us"', b'"end_us"', b'"owner"'):
                    self.assertNotIn(private, raw)

    def test_v2_restore_rejects_tampering_and_invalid_metric_even_when_repinned(self):
        raw = self.record(version=2)
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            restore(raw.replace(b'"reviewed_unobservable_us":0', b'"reviewed_unobservable_us":1'), pin(raw))
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            restore(raw, "0" * 64)
        with self.assertRaisesRegex(ValueError, "expected SHA-256"):
            restore(raw, "not-a-digest")

        run = json.loads(raw)
        result = run["candidate"]["result"]
        metric = "reviewed_unobservable_us"
        for value in (None, -1, False, 0.0):
            with self.subTest(value=value):
                result[metric] = value
                altered = json.dumps(run, sort_keys=True, separators=(",", ":")).encode("ascii")
                with self.assertRaisesRegex(ValueError, "expected nonnegative integers"):
                    restore(altered, pin(altered))
        del result[metric]
        altered = json.dumps(run, sort_keys=True, separators=(",", ":")).encode("ascii")
        with self.assertRaisesRegex(ValueError, "unexpected fields"):
            restore(altered, pin(altered))

        for original, old, new in ((raw, b".v2", b".v1"), (self.record(), b".v1", b".v2")):
            altered = original.replace(old, new)
            with self.subTest(schema=new), self.assertRaisesRegex(ValueError, "unexpected fields"):
                restore(altered, pin(altered))

    def test_export_rejects_unsupported_versions(self):
        self.assertEqual(self.record(version=1), self.record())
        for version in (0, 3, True, 2.0, "2"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                self.record(version=version)

    def test_input_order_is_irrelevant_but_inputs_and_policy_are_pinned(self):
        a, b = Cut("702", "401", 199, 303), Cut("703", "401", 700, 900)

        def record(cuts, **changes):
            return self.record(baseline=("a" * 64, cuts), **changes)

        first = record([a, b])
        self.assertNotEqual(first, record([a._replace(start_us=198), b]))
        self.assertEqual(first, record([b, a]))
        self.assertNotEqual(first, record([a, b], start_tolerance_us=1))

    def test_export_rejects_unidentified_releases_and_exposed_labels(self):
        with self.assertRaises(ValueError):
            self.record(baseline=("/private/release", []))
        with self.assertRaises(ValueError):
            self.record(candidate=("a" * 64, []))
        self.rev = self.store.append({"401": source()}, {"601": label(prediction_seen=True)})
        with self.assertRaises(ValueError):
            self.record()

    def test_restore_checks_pin_and_rejects_noncanonical_or_private_fields(self):
        raw = self.record()
        with self.assertRaises(ValueError):
            restore(raw, "0" * 64)
        for altered in (raw + b" ", raw.replace(b'"matched":1', b'"matched":1,"matched":1'),
                        raw.replace(b'"missed":0', b'"missed":false'),
                        raw.replace(b'"cuts":"', b'"cuts":"private/'),
                        raw.replace(b"chalkcut.timing-comparison.v1", b"future"),
                        raw.replace(b'"policy":', b'"path":"/private/movie","policy":'),
                        raw.replace(b'"unscored":0', b'"track":[1,2],"unscored":0')):
            with self.subTest(altered=altered), self.assertRaises(ValueError):
                restore(altered, pin(altered))

    def test_expired_permission_cannot_start_new_comparison(self):
        historical = self.store.load(self.rev)
        historical["sources"]["401"]["until"] = "2000-01-01"
        raw = json.dumps(historical, sort_keys=True, separators=(",", ":")).encode()
        self.rev = pin(raw)
        (self.root / self.rev).write_bytes(raw)
        with self.assertRaisesRegex(ValueError, "expired"):
            self.record()

    def test_shared_and_independent_cut_iterators_restore_the_same_counts(self):
        cuts = [Cut("701", "401", 198, 303)]
        reference = self.record(baseline=("a" * 64, cuts), candidate=("b" * 64, cuts))
        for shared in (True, False):
            first = iter(cuts)
            second = first if shared else iter(cuts)
            with self.subTest(shared=shared):
                raw = self.record(baseline=("a" * 64, first), candidate=("b" * 64, second))
                run = restore(raw, pin(raw))
                self.assertEqual(run["baseline"]["result"]["matched"], 1)
                self.assertEqual(run["candidate"]["result"]["matched"], 1)
                self.assertEqual(raw, reference)
