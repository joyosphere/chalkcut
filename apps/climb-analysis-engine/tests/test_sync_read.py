import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from datetime import date
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import export
from engine_lab.sync_read import seek
from test_dataset import source


class SyncReadTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.rev = self.store.append({"401": source(), "402": source()}, {})
        self.a = [Cut("3", "402", 200, 300), Cut("2", "401", 250, 400),
                  Cut("1", "401", 200, 300)]
        self.b = [Cut("4", "401", 300, 400)]
        raw = export(self.store, self.rev, baseline=("a" * 64, self.a), candidate=("b" * 64, self.b),
                     start_tolerance_us=5, end_tolerance_us=5)
        self.pin = hashlib.sha256(raw).hexdigest()
        self.record = self.root / "run"
        self.record.write_bytes(raw)
        self.before = self.snapshot()
        self.inputs = self.a[:], self.b[:]

    def snapshot(self):
        return {p.name: p.read_bytes() for p in self.root.iterdir()}

    def tearDown(self):
        self.assertEqual(self.snapshot(), self.before)
        self.assertEqual((self.a, self.b), self.inputs)

    def read(self, media="401", at_us=250, **changes):
        sides = dict(baseline=self.a, candidate=self.b) | changes
        return seek(self.store, self.record.read_bytes(), self.pin, media, at_us, **sides)

    def test_same_original_time_includes_all_and_only_active_cuts(self):
        for t, a, b in [(100, (), ()), (199, (), ()), (200, ("1",), ()),
                        (250, ("1", "2"), ()), (300, ("2",), ("4",)),
                        (400, (), ()), (1000, (), ())]:
            with self.subTest(t=t):
                self.assertEqual(self.read(at_us=t), (a, b))

    def test_other_source_and_unknown_source(self):
        self.assertEqual(self.read("402"), (("3",), ()))
        with self.assertRaisesRegex(ValueError, "unknown media"):
            self.read("403")

    def test_missing_detail_is_not_an_empty_prediction(self):
        self.assertEqual(self.read(baseline=None), (None, ()))
        self.assertEqual(self.read(candidate=None), (("1", "2"), None))
        self.assertEqual(self.read(baseline=None, candidate=None), (None, None))

    def test_clock_is_original_integer_microseconds(self):
        for t in (99, 1001, True, 250.0):
            with self.subTest(t=t), self.assertRaisesRegex(ValueError, "original time"):
                self.read(at_us=t)

    def test_wrong_or_partial_cut_evidence_refuses_the_comparison(self):
        for role, cuts in [("baseline", self.a[1:]), ("candidate", self.a),
                           ("candidate", []), ("baseline", self.a + [self.a[0]])]:
            with self.subTest(role=role), self.assertRaisesRegex(ValueError, role + " cuts"):
                self.read(**{role: cuts})

    def test_unpinned_record_is_not_read(self):
        self.pin = "0" * 64
        with self.assertRaisesRegex(ValueError, "run digest mismatch"):
            self.read()

    def test_expired_source_is_not_queried(self):
        with patch("engine_lab.sync_read.date", wraps=date, create=True) as clock:
            clock.today.return_value = date(2100, 1, 1)
            with self.assertRaisesRegex(ValueError, "expired"):
                self.read()

    def test_verified_empty_list_is_available(self):
        raw = export(self.store, self.rev,
                     baseline=("a" * 64, []), candidate=("b" * 64, []),
                     start_tolerance_us=0, end_tolerance_us=0)
        self.assertEqual(seek(self.store, raw, hashlib.sha256(raw).hexdigest(), "401", 250,
                              baseline=[], candidate=None), ((), None))

    def test_wrong_row_type_is_not_cut_evidence(self):
        with self.assertRaisesRegex(ValueError, "candidate cuts"):
            self.read(candidate=[self.b[0]._asdict()])
