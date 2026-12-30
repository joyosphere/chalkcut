from dataclasses import FrozenInstanceError, replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio.feedback import Draft, review, research_label


class FieldFeedbackTests(unittest.TestCase):
    def setUp(self):
        self.draft = Draft("401", "attempt", 100, 300, prediction_seen=True)
        self.grant = dict(media="401", research_allowed=True, purpose="engine_evaluation",
                          until="2099-12-31", root_id="301")

    def reviewed(self, **changes):
        return review(self.draft, **(dict(human_reviewed=True, reviewer="501",
                      prediction_seen=False, kind="no_climb", start_us=110, end_us=290) | changes))

    def test_review_preserves_draft_and_prediction_exposure(self):
        revised = self.reviewed()
        self.assertIsNotNone(revised, "human review must produce a separate revision")
        self.assertIs(revised.draft, self.draft)
        self.assertEqual((self.draft.kind, self.draft.start_us), ("attempt", 100))
        self.assertEqual((revised.kind, revised.start_us, revised.end_us), ("no_climb", 110, 290))
        self.assertTrue(revised.prediction_seen)
        with self.assertRaises(FrozenInstanceError):
            revised.kind = "attempt"
        unseen = replace(self.draft, prediction_seen=False)
        for seen in (False, True):
            result = review(unseen, human_reviewed=True, reviewer="501", prediction_seen=seen,
                            kind="attempt", start_us=100, end_us=300)
            self.assertIs(result.prediction_seen, seen)

    def test_requires_explicit_review_and_structured_values(self):
        for changes in (dict(human_reviewed=False), dict(human_reviewed=1), dict(reviewer=""),
                        dict(reviewer="name@example.org"), dict(kind="private note"),
                        dict(start_us=True), dict(end_us=100), dict(prediction_seen=0)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.reviewed(**changes)
        for changes in (dict(media="/private/clip"), dict(kind="raw note"), dict(end_us=100),
                        dict(start_us=False), dict(prediction_seen=None)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                replace(self.draft, **changes)

    def test_research_requires_review_and_matching_current_permission(self):
        revised = self.reviewed()
        with self.assertRaises(ValueError):
            research_label(self.draft, root_id="301", permission=self.grant)
        with self.assertRaises(ValueError):
            research_label(revised, root_id="301")
        for changes in (dict(media="402"), dict(research_allowed=False), dict(research_allowed=1),
                        dict(purpose="training"), dict(until="2000-01-01"), dict(until="never"),
                        dict(root_id="302"), dict(path="/private/clip")):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                research_label(revised, root_id="301", permission=self.grant | changes)
        with self.assertRaises(ValueError):
            research_label(revised, root_id="/private", permission=self.grant | dict(root_id="/private"))

    def test_permitted_handoff_is_metadata_only(self):
        self.assertEqual(research_label(self.reviewed(), root_id="301", permission=self.grant),
                         dict(media="401", human_reviewed=True, reviewer="501", kind="no_climb",
                              start_us=[110, 110], end_us=[290, 290], prediction_seen=True,
                              ownership="unknown", owner=None))

    def test_copy_cannot_turn_exposed_review_into_blind_dataset(self):
        from tempfile import TemporaryDirectory
        from engine_lab.dataset import DatasetRevision
        from test_dataset import source

        with TemporaryDirectory() as directory:
            store = DatasetRevision(directory)
            sources = {"401": source(split="holdout")}
            def append(revision):
                label = research_label(revision, root_id="301", permission=self.grant)
                return store.append(sources, {"601": label})

            for draft_seen, reviewer_seen in ((True, False), (False, True)):
                self.draft = replace(self.draft, prediction_seen=draft_seen)
                reviewed = self.reviewed(prediction_seen=reviewer_seen)
                with self.subTest(draft_seen=draft_seen):
                    with self.assertRaisesRegex(ValueError, "exposed blind label"):
                        append(reviewed)
                    with self.assertRaises((ValueError, TypeError)):
                        append(replace(reviewed, prediction_seen=False))
                    with self.assertRaises(ValueError):
                        replace(reviewed, reviewer_seen=False)
                    with self.assertRaises((ValueError, TypeError)):
                        append(replace(reviewed, reviewer_seen=False, human_reviewed=True))
            self.assertEqual(list(Path(directory).iterdir()), [])
            self.draft = replace(self.draft, prediction_seen=False)
            digest = append(self.reviewed(prediction_seen=False))
            self.assertFalse(store.load(digest)["labels"]["601"]["prediction_seen"])

    def test_copy_cannot_publish_free_text_reviewer(self):
        with self.assertRaises(ValueError):
            research_label(replace(self.reviewed(), reviewer="private note"),
                           root_id="301", permission=self.grant)
        with self.assertRaises(ValueError):
            replace(self.reviewed(), reviewer="private note", human_reviewed=True)
        # Simulate an invalid restored record that skipped dataclass construction.
        restored = self.reviewed()
        object.__setattr__(restored, "reviewer", "private note")
        with self.assertRaises(ValueError):
            research_label(restored, root_id="301", permission=self.grant)
