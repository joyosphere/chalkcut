"""Process-local admission with controlled synthetic inputs, no media or device."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import date
from hashlib import sha256
from inspect import signature
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from engine_lab.dataset import DatasetRevision
from engine_lab.manual_selection import SyntheticLab
from studio.input_release import InputSource


class SelectionSourceTests(unittest.TestCase):
    def setUp(self):
        self.digests = {pin: sha256(pin.encode()).hexdigest() for pin in "ABC"}
        self.on_create = {}
        self.marker = 1

        def release(pin):
            def create():
                if pin in self.on_create:
                    self.on_create[pin]()
                return SimpleNamespace(input_sha256=self.digests[pin], step=self.step)
            return InputSource(create, lambda: {pin}, float(ord(pin)))
        self.enterContext(patch("studio.input_release.select_release", release))
        self.root = self.enterContext(TemporaryDirectory())
        store = DatasetRevision(self.root)
        source = dict(session="101", parent_source="201", split="dev", blind=False,
                      first_us=0, last_us=3_400_000, root_id="301", research_allowed=True,
                      purpose="engine_evaluation", until="2099-12-31")
        label = dict(media="401", kind="attempt", start_us=[0, 0], end_us=[3_000_000]*2,
                     human_reviewed=True, reviewer="501", prediction_seen=False,
                     ownership="confirmed", owner="81")
        parent = store.append({"401": source}, {"601": label})
        self.revision = store.append({"401": source}, {"601": dict(label, reviewer="502")}, parent)

    def step(self, frame, t):
        cut = dict(takeoff=0., end=3.) if t == 3.3 else None
        return frame, dict(t=t, person=True, ambiguous=False, marker_conflict=False,
                           track_conflict=False, marker=self.marker, cut=cut)

    def test_admission_requires_opt_in_and_captures_the_whole_source(self):
        self.assertIn("field_shared", signature(SyntheticLab).parameters)
        with self.assertRaises(ValueError):
            SyntheticLab("A").admit_input()
        lab = SyntheticLab("A", field_shared=True)
        first = lab.admit_input()
        self.assertIsInstance(first, InputSource)
        run = lab.evaluate_revision("B", self.root, self.revision)
        self.assertEqual(lab.admit_input().valid_ids(), {"A"})
        lab.select(run)
        second = lab.admit_input()
        lab.rollback()
        for snapshot, pin in ((first, "A"), (second, "B"), (lab.admit_input(), "A")):
            self.assertEqual((snapshot.create().input_sha256, snapshot.valid_ids(), snapshot.max_gap),
                             (self.digests[pin], {pin}, ord(pin)))
            self.assertIsNot(snapshot.create(), snapshot.create())

    def test_only_current_external_correct_execution_can_switch(self):
        lab = SyntheticLab("A", field_shared=True)
        def compare():
            return lab.evaluate_revision("B", self.root, self.revision)

        foreign = SyntheticLab("A", field_shared=True).evaluate_revision("B", self.root, self.revision)
        for marker in (2, None):
            self.marker = marker
            with self.assertRaises(ValueError):
                lab.select(compare())
        self.marker = 1
        past, current = compare(), compare()
        for invalid in (foreign, past, current._replace(), current.history, self.digests["B"]):
            with self.assertRaises(ValueError):
                lab.select(invalid)
        internal = lab.evaluate("B")
        with self.assertRaises(ValueError):
            lab.select(internal)
        self.assertEqual(lab.admit_input().valid_ids(), {"A"})

    def test_each_create_and_transition_verifies_its_own_captured_digest(self):
        lab = SyntheticLab("A", field_shared=True)
        first = lab.admit_input()
        run = lab.evaluate_revision("B", self.root, self.revision)
        for pin, create in (("B", lambda: lab.select(run)), ("A", first.create)):
            with self.subTest(pin=pin), patch.dict(self.digests, {pin: "0"*64}):
                with self.assertRaises(RuntimeError):
                    create()
            self.assertEqual(lab.admit_input().valid_ids(), {"A"})
        lab.select(run)
        second = lab.admit_input()
        with patch.dict(self.digests, {"A": "1"*64, "B": "2"*64}):
            for verify in (lab.rollback, first.create, second.create):
                with self.assertRaises(RuntimeError):
                    verify()
            self.assertEqual(lab.admit_input().valid_ids(), {"B"})
        lab.rollback()

    def test_expiry_after_create_blocks_return_and_switch_but_not_baseline_recovery(self):
        lab = SyntheticLab("A", field_shared=True)
        run = lab.evaluate_revision("B", self.root, self.revision)
        with patch("engine_lab.manual_selection.date", wraps=date) as clock:
            def midnight():
                clock.today.return_value = date(2100, 1, 1)

            clock.today.return_value = date(2099, 12, 31)
            with patch.dict(self.on_create, B=midnight), self.assertRaises(ValueError):
                lab.select(run)
            self.assertEqual(lab.admit_input().valid_ids(), {"A"})
            clock.today.return_value = date(2099, 12, 31)
            lab.select(run)
            snapshot = lab.admit_input()
            with patch.dict(self.on_create, B=midnight), self.assertRaises(ValueError):
                snapshot.create()
            with self.assertRaises(ValueError):
                lab.admit_input()
            with self.assertRaises(ValueError):
                lab.open_session()
            lab.rollback()
            self.assertEqual(lab.admit_input().valid_ids(), {"A"})

    def test_rollback_to_an_earlier_candidate_retains_its_expiry(self):
        lab = SyntheticLab("A", field_shared=True)
        for pin in "BC":
            lab.select(lab.evaluate_revision(pin, self.root, self.revision))
        with patch("engine_lab.manual_selection.date", wraps=date) as clock:
            clock.today.return_value = date(2099, 12, 31)

            def midnight():
                clock.today.return_value = date(2100, 1, 1)

            with patch.dict(self.on_create, B=midnight), self.assertRaises(ValueError):
                lab.rollback()
            clock.today.return_value = date(2099, 12, 31)
            self.assertEqual(lab.admit_input().valid_ids(), {"C"})
            lab.rollback()
            midnight()
            with self.assertRaises(ValueError):
                lab.admit_input()

    def test_slow_selection_allows_admission_but_serializes_competing_operators(self):
        lab = SyntheticLab("A", field_shared=True)
        run = lab.evaluate_revision("B", self.root, self.revision)
        verifying, release, competing = Event(), Event(), Event()

        def block():
            verifying.set()
            if not release.wait(5):
                raise AssertionError("selection stalled")

        def compete():
            competing.set()
            return lab.evaluate_revision("C", self.root, self.revision)

        with ThreadPoolExecutor(3) as pool, patch.dict(self.on_create, B=block):
            selecting = pool.submit(lab.select, run)
            try:
                self.assertTrue(verifying.wait(3))
                evaluating = pool.submit(compete)
                self.assertTrue(competing.wait(3))
                admitted = pool.submit(lab.admit_input).result(timeout=3)
                self.assertEqual(admitted.valid_ids(), {"A"})
                # Without writer serialization C finishes against A and loses its pending result.
                with self.assertRaises(TimeoutError):
                    evaluating.result(timeout=0.2)
            finally:
                release.set()
            selecting.result(timeout=3)
            current = evaluating.result(timeout=3)
        self.assertEqual(lab.admit_input().valid_ids(), {"B"})
        lab.select(current)
        self.assertEqual(lab.admit_input().valid_ids(), {"C"})
        self.assertEqual(admitted.create().input_sha256, self.digests["A"])
