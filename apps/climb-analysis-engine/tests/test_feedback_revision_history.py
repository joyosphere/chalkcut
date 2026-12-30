"""Synthetic metadata only: Field review -> dataset correction -> historical timing result."""
from hashlib import sha256
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_lab.clip_evaluation import Cut
from engine_lab.dataset import DatasetRevision
from engine_lab.run_manifest import export, restore
from studio.feedback import Draft, research_label, review


class FeedbackRevisionHistoryTests(unittest.TestCase):
    def test_permission_and_corrected_boundary_reach_the_restored_run(self):
        draft = Draft("401", "attempt", 100, 300, prediction_seen=False)
        grant = dict(media=draft.media, research_allowed=True, purpose="engine_evaluation",
                     until="2099-12-31", root_id="301")
        source = dict(session="101", parent_source="201", split="dev", blind=False,
                      first_us=0, last_us=1000,
                      **{key: value for key, value in grant.items() if key != "media"})
        with TemporaryDirectory() as tmp:
            store = DatasetRevision(tmp)

            def record(end_us, permission, parent=None):
                reviewed = review(draft, human_reviewed=True, reviewer="501", kind=draft.kind,
                                  start_us=draft.start_us, end_us=end_us, prediction_seen=False)
                label = research_label(reviewed, root_id=source["root_id"], permission=permission)
                return store.append({draft.media: source}, {"601": label}, parent)

            with self.assertRaisesRegex(ValueError, "matching research permission required"):
                record(draft.end_us, None)
            self.assertEqual(list(Path(tmp).iterdir()), [])
            parent = record(draft.end_us, grant)
            child = record(290, grant, parent)
            self.assertEqual(store.load(child)["parent"], parent)
            self.assertEqual(store.load(parent)["labels"]["601"]["end_us"], [300, 300])
            corrected = store.load(child)["labels"]["601"]
            self.assertEqual(corrected["end_us"], [290, 290])
            self.assertEqual((corrected["ownership"], corrected["owner"]), ("unknown", None))

            # Caller-supplied cuts and producer IDs, not evidence of model execution.
            baseline = ("a" * 64, [Cut("701", draft.media, 100, 300)])
            candidate = ("b" * 64, [Cut("702", draft.media, 100, 290)])
            histories = []
            for revision in (parent, child):
                raw = export(store, revision, baseline=baseline, candidate=candidate,
                             start_tolerance_us=0, end_tolerance_us=0)
                path = Path(tmp) / (revision + ".run")
                path.write_bytes(raw)
                histories.append((path, sha256(raw).hexdigest()))
            for (path, digest), revision, matches in zip(histories, (parent, child), ((1, 0), (0, 1))):
                run = restore(path.read_bytes(), digest)
                self.assertEqual(run["revision"], revision)
                self.assertEqual(tuple(run[r]["result"]["matched"] for r in ("baseline", "candidate")), matches)
            with self.assertRaisesRegex(ValueError, "run digest mismatch"):
                restore(histories[1][0].read_bytes(), histories[0][1])
