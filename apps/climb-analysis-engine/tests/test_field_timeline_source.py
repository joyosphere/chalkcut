import hashlib
from pathlib import Path
import shutil
import subprocess
import unittest


STATIC = Path(__file__).resolve().parents[1] / "studio" / "static"
TIMELINE = STATIC / "review-timeline.js"
STYLE = STATIC / "review.css"
NODE = shutil.which("node")

# Member SHA-256 values from verified source snapshot
# d832088dc499d89d3ad6821456a1d444fa2997d77344a1de0d677411c84075b8.
TIMELINE_SHA256 = "3af23e478fbf7a8b73b21d022cf21df79a457405943c48da49776edcdd4ec2fd"
STYLE_SHA256 = "8bc0e9b39bc33d89179e2ec80bc9a9407dabc19790b096df9ac721305277aacd"


class FieldTimelineSourceTests(unittest.TestCase):
    def assert_sealed_bytes(self, path, expected):
        self.assertTrue(path.is_file(), f"{path.name} is missing")
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), expected, path.name)

    def test_timeline_script_matches_sealed_bytes(self):
        self.assert_sealed_bytes(TIMELINE, TIMELINE_SHA256)

    def test_review_stylesheet_matches_sealed_bytes(self):
        self.assert_sealed_bytes(STYLE, STYLE_SHA256)

    @unittest.skipUnless(NODE, "optional timeline behavior check requires Node.js")
    def test_timeline_preserves_unmeasured_gaps_and_steps_by_sample_time(self):
        self.assertTrue(TIMELINE.is_file(), "the timeline helper must be available to load")
        result = subprocess.run(
            [NODE, "-e", """
const assert = require('node:assert/strict');
const {build, frameAt, stepTime} = require(process.argv[1]);
const model = build([
  {t: 0, state: 'climbing'},
  {t: 0.125, state: 'climbing'},
  {t: 0.75, state: 'on the mat'},
  {t: 0.875, state: 'on the mat'},
], 8);
assert.deepEqual(model.segments, [
  {start: 0, end: 0.125, state: 'CLIMBING'},
  {start: 0.75, end: 0.875, state: 'ON_THE_MAT'},
], 'state segments must not fill the dropped-sample gap');
assert.equal(frameAt(model, 0.0625).t, 0);
assert.equal(frameAt(model, 0.125).t, 0.125);
assert.equal(frameAt(model, 0.25), null);
assert.equal(frameAt(model, 1), null);
assert.equal(stepTime(model, 0.125, 1, 1), 0.75);
assert.equal(stepTime(model, 0.75, -1, 1), 0.125);
""", str(TIMELINE)],
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
