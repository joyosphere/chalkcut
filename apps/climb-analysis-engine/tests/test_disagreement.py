from hashlib import sha256
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.disagreement import disagreement_intervals
from engine_lab.run_manifest import export
from engine_lab.sync_read import seek
from test_dataset import source


class DisagreementTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store = DatasetRevision(self.root)
        self.rev = self.store.append({"401": source(), "402": source()}, {})
        self.a = [Cut("5", "402", 120, 180), Cut("1", "401", 100, 200),
                  Cut("2", "401", 150, 250), Cut("3", "401", 250, 300),
                  Cut("4", "401", 700, 750)]
        self.b = [Cut("10", "401", 210, 220), Cut("6", "401", 200, 275), Cut("7", "401", 300, 301),
                  Cut("8", "401", 700, 750), Cut("9", "401", 990, 1000)]
        self.record(self.a, self.b)

    def record(self, a, b):
        self.raw = export(self.store, self.rev, baseline=("a" * 64, a),
                          candidate=("b" * 64, b), start_tolerance_us=0, end_tolerance_us=0)
        self.pin = sha256(self.raw).hexdigest()

    def read(self, media="401", **changes):
        sides = dict(baseline=self.a, candidate=self.b) | changes
        return disagreement_intervals(self.store, self.raw, self.pin, media, **sides)

    def test_maximal_single_role_intervals_match_seek_at_every_boundary(self):
        before = {p: p.read_bytes() for p in self.root.iterdir()}
        inputs = self.a[:], self.b[:]
        expected = {"401": ((100, 200, "baseline"), (275, 300, "baseline"),
                            (300, 301, "candidate"), (990, 1000, "candidate")),
                    "402": ((120, 180, "baseline"),)}
        for media, spans in expected.items():
            actual = self.read(media)
            self.assertEqual(actual, spans)
            boundaries = {t for cut in self.a + self.b if cut.media == media
                          for t in (cut.start_us, cut.end_us)}
            for t in sorted({100, 1000} | boundaries | {v - 1 for v in boundaries if v > 100}):
                with self.subTest(media=media, t=t):
                    a, b = seek(self.store, self.raw, self.pin, media, t,
                                baseline=self.a, candidate=self.b)
                    role = [] if bool(a) == bool(b) else ["baseline" if a else "candidate"]
                    self.assertEqual([r for start, end, r in actual if start <= t < end], role)
        self.assertEqual((self.a, self.b), inputs)
        self.assertEqual({p: p.read_bytes() for p in self.root.iterdir()}, before)

    def test_unavailable_is_not_verified_empty_or_agreement(self):
        self.record([], [])
        self.assertEqual(self.read(baseline=[], candidate=[]), ())
        for a, b in ((None, []), ([], None), (None, None)):
            with self.subTest(a=a, b=b):
                self.assertIsNone(self.read(baseline=a, candidate=b))
        self.record([], self.b)
        self.assertEqual(self.read(baseline=())[0], (200, 275, "candidate"))

    def test_missing_role_cannot_bypass_evidence_checks(self):
        cases = (("baseline cuts", dict(baseline=self.a[1:], candidate=None)),
                 ("candidate cuts", dict(baseline=None, candidate=self.a)),
                 ("baseline cuts", dict(baseline=iter(self.a), candidate=None)),
                 ("candidate cuts", dict(candidate=[self.b[0]._asdict()], baseline=None)))
        for message, sides in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                self.read(**sides)
        with self.assertRaisesRegex(ValueError, "unknown media"):
            self.read("403", baseline=None, candidate=None)

    def test_wrong_run_pin_is_rejected_even_without_cuts(self):
        self.pin = "0" * 64
        with self.assertRaisesRegex(ValueError, "run digest mismatch"):
            self.read(baseline=None, candidate=None)

    def test_expired_source_is_not_queried(self):
        from datetime import date
        from unittest.mock import patch

        with patch("engine_lab.sync_read.date", wraps=date) as clock:
            clock.today.return_value = date(2100, 1, 1)
            with self.assertRaisesRegex(ValueError, "expired"):
                self.read()

    def test_tampered_revision_is_not_queried(self):
        (self.root / self.rev).write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "revision digest mismatch"):
            self.read()
