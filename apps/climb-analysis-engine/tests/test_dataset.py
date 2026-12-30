import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.dataset import DatasetRevision
from clip_evaluation_checks import ClipEvaluationTests  # Registered in the tracked engine suite.
from evaluation_summary_checks import EvaluationSummaryTests
from workbench_checks import WorkbenchTests
from label_intake_checks import LabelIntakeTests
from ownership_evaluation_checks import OwnershipEvaluationTests


def source(**changes):
    return dict(session="101", parent_source="201", split="dev", blind=changes.get("split") == "holdout",
                first_us=100, last_us=1000, research_allowed=True,
                purpose="engine_evaluation", until="2099-12-31", root_id="301") | changes


def label(**changes):
    return dict(media="401", kind="attempt", start_us=[200, 220], end_us=[300, 300],
                human_reviewed=True, reviewer="501", prediction_seen=False,
                ownership="unknown", owner=None) | changes


class DatasetTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)

    def add(self, s=None, l=None, parent=None):
        return self.store.append({"401": source() if s is None else s},
                                 {"601": label() if l is None else l}, parent)

    def test_canonical_export_and_correction(self):
        first = self.add()
        self.assertIsInstance(first, str, "expected an immutable revision ID")
        raw = (self.root / first).read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), first)
        self.assertEqual(self.add(dict(reversed(list(source().items())))), first)
        second = self.add(l=label(start_us=[205, 205]), parent=first)
        self.assertNotEqual(first, second)
        self.assertEqual(self.store.load(second)["parent"], first)
        self.assertEqual(self.store.load(first)["labels"]["601"], label())
        self.assertEqual((self.root / first).read_bytes(), raw)

    def test_verified_load_rejects_changed_parent_and_false_digest(self):
        first = self.add()
        second = self.add(parent=first)
        (self.root / first).write_bytes(b"{}")
        for digest in (first, second, str(self.root / first)):
            with self.subTest(digest=digest), self.assertRaises(ValueError):
                self.store.load(digest)
        self.assertRaises(ValueError, self.add)

    def test_research_permission_and_private_fields(self):
        bad = [({"research_allowed": x}, {}) for x in (False, 1, None)]
        bad += [({"blind": 1}, {}), ({"blind": True}, {}), ({"until": "2000-01-01"}, {}), ({"purpose": "training"}, {}),
                ({"root_id": "/private/media"}, {}), ({"path": "/tmp/raw.mov"}, {}),
                ({"engine_release": "12"}, {}), ({"session": "name@example.org"}, {}),
                ({}, {"reviewer": "name@example.org"}), ({}, {"joints": [[0, 1]]}),
                ({}, {"human_reviewed": False}), ({}, {"ownership": "inferred"}),
                ({}, {"owner": "601"}), ({}, {"ownership": "confirmed"}),
                ({}, {"media": "402"}), ({}, {"prediction_seen": 0})]
        for s, l in bad:
            with self.subTest(s=s, l=l), self.assertRaises(ValueError):
                self.add(source(**s), label(**l))
        self.assertEqual(list(self.root.iterdir()), [])
        digest = self.add(l=label(ownership="confirmed", owner="701"))
        self.assertEqual(self.store.load(digest)["labels"]["601"]["owner"], "701")

    def test_imported_manifest_cannot_bypass_schema(self):
        record = self.store.load(self.add())
        for raw in (json.dumps(record).encode(), json.dumps(record | {"email": "x"},
                    sort_keys=True, separators=(",", ":")).encode()):
            digest = hashlib.sha256(raw).hexdigest()
            (self.root / digest).write_bytes(raw)
            self.assertRaises(ValueError, self.store.load, digest)

    def test_review_states_are_not_implicit_negatives(self):
        for kind in ("no_climb", "unlabeled", "unobservable", "occluded", "unidentifiable"):
            entry = label(kind=kind, start_us=[100, 100])
            self.assertEqual(self.store.load(self.add(l=entry))["labels"]["601"], entry)
        self.assertRaises(ValueError, self.add, l=label(kind="negative_or_unknown"))
        self.assertRaises(ValueError, self.add, l=label(kind="no_climb"))  # uncertain endpoints cannot certify negative time

    def test_original_time_windows_are_ordered_and_bounded(self):
        for a, b in (([99, 100], [300, 300]), ([200, 200], [300, 1001]),
                     ([220, 200], [300, 300]), ([200, 250], [240, 300]),
                     ([120, 120], [120, 120]), ([True, 200], [300, 300]),
                     ([200.0, 220], [300, 300]), ([200], [300, 300])):
            with self.subTest(a=a, b=b), self.assertRaises(ValueError):
                self.add(l=label(start_us=a, end_us=b))
        for bounds in ((100, 90), (True, 1000), (100, 1000.5)):
            with self.subTest(bounds=bounds), self.assertRaises(ValueError):
                self.store.append({"401": source(first_us=bounds[0], last_us=bounds[1])}, {})

    def test_blind_holdout_rejects_exposure_and_landmarks(self):
        self.add(s=source(split="holdout"))
        with self.subTest(case="exposed"), self.assertRaises(ValueError):
            self.add(s=source(split="holdout"), l=label(prediction_seen=True))
        for key in ("1705", "1713", "1716", "1720"):
            for src in (source(parent_source=key), source(session=key)):
                with self.subTest(key=key, src=src), self.assertRaises(ValueError):
                    self.add(s=src | {"split": "holdout"})
            self.assertRaises(ValueError, self.store.append, {key: source(split="train")}, {})

    def test_shared_session_or_derivative_cannot_cross_splits(self):
        for split in ("train", "holdout"):
            other = source(split=split, session="102", parent_source="202")
            self.store.append({"401": source(), "402": other}, {})
            for group in ({"session": "101"}, {"parent_source": "201"}, {"parent_source": "401"}):
                with self.subTest(group=group, split=split), self.assertRaises(ValueError):
                    self.store.append({"401": source(), "402": other | group}, {})
        self.assertRaises(ValueError, self.add, source(split="blind-ish"))

    def test_correction_cannot_erase_exposure_or_reassign_groups(self):
        seen = label(prediction_seen=True)
        first = self.add(l=seen)
        self.add(l=seen | {"reviewer": "502"}, parent=first)
        for s, l in [({"401": source()}, {"601": label()}), ({"401": source()}, {}),
                     ({"401": source(split="holdout")}, {"601": label()}),
                     ({"401": source(session="102")}, {"601": seen}), ({}, {}),
                     ({"401": source(), "402": source()}, {"601": seen | {"media": "402"}})]:
            with self.subTest(s=s, l=l), self.assertRaises(ValueError):
                self.store.append(s, l, first)
        self.assertRaises((FileNotFoundError, ValueError), self.add, parent="a" * 64)

    def test_imported_correction_cannot_restore_blind_status(self):
        first = self.add(l=label(prediction_seen=True))
        child = self.store.load(first)
        child["parent"] = first
        child["labels"]["601"]["prediction_seen"] = False
        raw = json.dumps(child, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        (self.root / digest).write_bytes(raw)
        self.assertRaises(ValueError, self.store.load, digest)

    def test_complete_negative_cannot_overlap_other_evidence(self):
        negative = label(kind="no_climb", start_us=[100, 100], end_us=[210, 210])
        for kind in ("attempt", "unlabeled", "unobservable"):
            other = label(kind=kind, start_us=[200, 200])
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                self.store.append({"401": source()}, {"601": negative, "602": other})
        self.store.append({"401": source()}, {"601": negative, "602": label(start_us=[210, 210])})

    def test_holdout_correction_retains_split_but_loses_blind_eligibility(self):
        independent = source(split="holdout", session="102", parent_source="202")
        sources = {"401": source(split="holdout"), "402": independent}
        labels = {"601": label(), "602": label(media="402")}
        parent = self.store.append(sources, labels)
        corrected = labels | {"601": label(prediction_seen=True, start_us=[205, 205])}
        excluded = sources | {"401": sources["401"] | {"blind": False}}
        child = self.store.append(excluded, corrected, parent)
        self.assertEqual(self.store.load(parent)["labels"], labels)
        self.assertEqual(self.store.load(child)["parent"], parent)
        later = self.store.append(excluded, corrected | {"601": corrected["601"] | {"reviewer": "502"}}, child)
        after = self.store.load(later)["sources"]
        self.assertEqual(after, excluded)
        self.assertEqual((after["401"]["blind"], after["402"]["blind"]), (False, True))
        self.assertRaises(ValueError, self.store.append, sources, corrected, later)


class HoldoutContractTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.groups = {"site_wall": ["11"], "device": ["21"], "person": ["31", "32"]}
        self.sources = {"401": source(groups=self.groups),
                        "402": source(session="102", parent_source="202", split="holdout",
                                      groups=self.groups | {"device": ["22"]})}

    def test_v2_declares_axes_and_allows_undeclared_sharing(self):
        try:
            digest = self.store.append(self.sources, {}, holdout_axes=["device"])
        except (ValueError, TypeError) as exc:
            self.fail(f"valid device-only holdout was rejected: {exc}")
        manifest = self.store.load(digest)
        self.assertEqual((manifest["schema"], manifest["holdout_axes"]), (2, ["device"]))
        self.assertEqual(manifest["sources"], self.sources)

    def test_legacy_export_retains_original_digest(self):
        digest = self.store.append({"401": source()}, {"601": label()})
        self.assertEqual(digest, "1f9e96b20a3428bb570f5dee7dae32f6f0e497b75e760cdedb8686e5d3354df3")
        self.assertNotIn("holdout_axes", self.store.load(digest))

    def test_each_declared_axis_is_disjoint_across_any_two_splits(self):
        for axis, values in self.groups.items():
            for split in ("train", "holdout"):
                # Sharing just one person must fail, even if the other people differ.
                groups = self.groups | {axis: ["99", values[-1]]}
                other = self.sources["402"] | {"groups": groups, "split": split, "blind": False}
                with self.subTest(axis=axis, split=split), self.assertRaisesRegex(ValueError, "crosses splits"):
                    self.store.append(self.sources | {"402": other}, {}, holdout_axes=[axis])
                self.store.append(self.sources | {"402": other | {"split": "dev"}}, {}, holdout_axes=[axis])

    def test_axis_evidence_and_declaration_are_validated(self):
        def reject(groups, axes):
            with self.assertRaises(ValueError):
                self.store.append({"401": source(groups=groups)}, {}, holdout_axes=axes)

        for groups in ({}, {"device": []}, {"device": None}, {"device": "21"},
                       {"device": ["camera-name"]}, {"device": [True]}, {"device": ["21", "21"]},
                       self.groups | {"email": ["12"]}):
            with self.subTest(groups=groups):
                reject(groups, ["device"])
        for axes in ("device", {}, [True], ["other"], ["device", "device"]):
            with self.subTest(axes=axes):
                reject(self.groups, axes)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_v2_preserves_unconditional_session_and_source_separation(self):
        for change in ({"session": "101"}, {"parent_source": "201"}, {"parent_source": "401"}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "crosses splits"):
                self.store.append(self.sources | {"402": self.sources["402"] | change}, {}, holdout_axes=["device"])

    def test_corrections_cannot_replace_groups_axes_or_drop_v2_evidence(self):
        parent = self.store.append(self.sources, {}, holdout_axes=["device"])
        self.store.append(self.sources, {"601": label()}, parent, holdout_axes=["device"])
        for axis in self.groups:
            changed = self.sources | {"401": source(groups=self.groups | {axis: ["98"]})}
            with self.subTest(axis=axis), self.assertRaises(ValueError):
                self.store.append(changed, {}, parent, holdout_axes=["device"])
        with self.assertRaises(ValueError):
            self.store.append(self.sources, {}, parent, holdout_axes=[])
        forged = self.store.load(parent)
        forged["schema"] = 1
        forged.pop("holdout_axes")
        for src in forged["sources"].values():
            src.pop("groups")
        forged["parent"] = parent
        raw = json.dumps(forged, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        (self.root / digest).write_bytes(raw)
        with self.assertRaises(ValueError):
            self.store.load(digest)

    def test_imported_v2_cannot_use_null_declaration_with_v1_sources(self):
        record = dict(schema=2, parent=None, holdout_axes=None, sources={"401": source()}, labels={})
        raw = json.dumps(record, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        (self.root / digest).write_bytes(raw)
        with self.assertRaises(ValueError):
            self.store.load(digest)

    def test_joint_declaration_checks_each_axis_not_the_combination(self):
        axes = ["person", "device"]
        other = self.sources["402"] | {"groups": {"person": ["21"], "device": ["22"]}}
        pair = self.sources | {"402": other}
        self.store.append(pair, {}, holdout_axes=axes)  # "21" belongs to two different axes.
        for shared in ({"person": ["32"]}, {"device": ["21"]}):
            with self.subTest(shared=shared), self.assertRaises(ValueError):
                self.store.append(pair | {"402": other | {"groups": other["groups"] | shared}},
                                  {}, holdout_axes=axes)
