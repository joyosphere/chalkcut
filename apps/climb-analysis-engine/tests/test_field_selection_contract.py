"""Public loopback Field routes, private Git inputs and fictional media only."""
from contextlib import closing
from http.client import HTTPConnection
from importlib.util import find_spec
import json
import sys
from threading import Event, Thread
from time import monotonic
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import input_release_checks as pins
from engine_lab.dataset import DatasetRevision
from engine_lab.manual_selection import SyntheticLab

TIMEOUT = 10

# Only the two disposable Git commits contain this step. Emit the executing
# engine's verified input digest, plus an independent release-specific signal.
STEP = """
    def step(self, frame, pts_seconds):
        cut = dict(start=0., takeoff=0., end=3.) if {candidate} and pts_seconds == 3.3 else None
        return frame, dict(t=float(pts_seconds), state={state!r}, digest=self.input_sha256,
                           step_pts=float(pts_seconds), cut=cut, marker=1, person=True, ambiguous=False,
                           marker_conflict=False, track_conflict=False)
"""


def correction(root):
    store = DatasetRevision(root)
    src = dict(session="101", parent_source="201", split="dev", blind=False, first_us=0,
               last_us=3_400_000, root_id="301", purpose="engine_evaluation",
               until="2099-12-31", research_allowed=True)
    label = dict(media="401", kind="attempt", start_us=[0, 0], end_us=[2_900_000]*2,
                 human_reviewed=True, reviewer="501", prediction_seen=False, ownership="unknown", owner=None)
    parent = store.append({"401": src}, {"601": label})
    verified = dict(label, reviewer="502", end_us=[3_000_000]*2, ownership="confirmed", owner="81")
    return store.append({"401": src}, {"601": verified}, parent)


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class FieldSelectionContractTests(unittest.TestCase):
    def setUp(self):
        import numpy as np
        self.frame = np.zeros((64, 64, 3), dtype=np.uint8)
        self.er = pins.InputReleaseChecks()
        self.addCleanup(self.er.doCleanups)
        self.er.setUp()
        self.enterContext(patch.multiple(sys.modules["numpy"], zeros=np.zeros, uint8=np.uint8))
        from studio.library import Library
        from studio.server import HTTP
        self.enterContext(patch("studio.server._field_import_allowed", return_value=True))

        base, self.a = self.release("baseline")
        self.lab = SyntheticLab(base, field_shared=True)
        self.pin, self.b = self.release("candidate")
        self.assertNotEqual(self.a[0], self.b[0])
        self.root = self.er.models.root / "corrections"
        self.root.mkdir()
        self.revision = correction(self.root)

        self.advance, self.observed = [Event() for _ in range(2)], [Event() for _ in range(2)]
        self.import_blocked, self.resume = Event(), Event()
        self.enterContext(patch.object(self.er.service, "encode_preview", return_value=(self.frame, b"jpeg")))
        def recorder(path):
            path.touch()
            return Mock()
        self.er.service.DiagnosticVideo.side_effect = recorder
        lib = Library(self.er.models.root / "library")
        self.addCleanup(lib.close)
        studio = self.er.service.Studio(lib, admit_input=self.lab.admit_input,
                                       camera_factory=self.camera, file_factory=self.file)
        self.addCleanup(studio.close)
        for gate in [*self.advance, self.resume]:
            self.addCleanup(gate.set)
        http = self.enterContext(HTTP(("127.0.0.1", 0), studio))
        self.port = http.server_port
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, TIMEOUT)
        self.addCleanup(http.shutdown)

    def release(self, state):
        self.er.path.write_bytes(self.er.good + STEP.format(state=state, candidate=state=="candidate").encode())
        self.er.git("add", ".")
        self.er.git("commit", "-qm", state)
        pin = self.er.git("rev-parse", "HEAD") + ":" + self.er.session
        digest = self.er.verifier.select_release(pin).create().input_sha256
        return pin, (digest, state)

    def camera(self, *args, **kwargs):
        def frames(stop):
            for i in range(2):
                yield i / 10, self.frame
                self.observed[i].set()  # Studio has consumed the preceding step.
                if not self.advance[i].wait(TIMEOUT):
                    raise RuntimeError("timed out waiting for the next Live frame")
        return SimpleNamespace(width=64, height=64, fps=10, frames=frames, close=lambda: None)

    def file(self, path):
        if path.read_bytes() == b"hold":
            self.import_blocked.set()
            if not self.resume.wait(TIMEOUT):
                raise RuntimeError("timed out waiting to release the importer")
        def frames(*args, **kwargs):
            for i in range(2):
                yield SimpleNamespace(bgr=self.frame, source_index=i, playback_t=i/10,
                                      stamp=SimpleNamespace(epoch=0, capture_us=i*100_000, reason=None))
        return SimpleNamespace(duration=.2, stamped_frames=frames, close=lambda: None)

    def response(self, conn, expected):
        response = conn.getresponse()
        body = response.read()
        self.assertEqual(response.status, expected, body)
        return json.loads(body)

    def get(self, path="/api/status"):
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=TIMEOUT)) as conn:
            conn.request("GET", path)
            return self.response(conn, 200)

    def live(self, action):
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=TIMEOUT)) as conn:
            conn.request("POST", "/api/live/"+action, '{"device":"0"}', {"Content-Type":"application/json"})
            self.response(conn, 202)

    def reserve(self, name, size):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=TIMEOUT)
        self.addCleanup(conn.close)
        conn.putrequest("POST", "/api/import")
        for k, v in {"X-Filename":name, "Content-Length":str(size), "Content-Type":"video/mp4"}.items():
            conn.putheader(k, v)
        conn.endheaders()  # No body until the test explicitly sends it.
        return conn

    def upload(self, name, data):
        conn = self.reserve(name, len(data))
        conn.send(data)
        return self.response(conn, 202)["id"]

    def wait_for(self, predicate):
        deadline = monotonic() + TIMEOUT
        while monotonic() < deadline:
            state = self.get()
            if predicate(state):
                return state
        self.fail(f"Field did not reach expected state: {state}")

    def compare(self):
        return self.lab.evaluate_revision(self.pin, self.root, self.revision)

    def assert_live(self, i, expected):
        self.assertTrue(self.observed[i].wait(TIMEOUT), self.get()["live"])
        live = self.get()["live"]
        row = live["row"]
        self.assertEqual((live["seq"], row["digest"], row["state"], row["step_pts"]), (i+1, *expected, i/10))

    def run_import_sequence(self, submit_before_rollback):
        self.live("start")
        self.assert_live(0, self.a)
        self.upload("hold.mp4", b"hold")
        self.assertTrue(self.import_blocked.wait(TIMEOUT))
        delayed = self.reserve("A-prime.mp4", 1)
        state = self.wait_for(lambda s: any(j["name"]=="A-prime.mp4" and j["status"]=="uploading"
                                            for j in s["imports"]))
        reserved = next(j["id"] for j in state["imports"] if j["name"]=="A-prime.mp4")
        comparison = self.compare()
        self.assertEqual(self.lab.open_session().input_sha256, self.a[0])
        self.lab.select(comparison)
        b = self.upload("B.mp4", b"B")
        def finish_upload():
            delayed.send(b"A")
            self.assertEqual(self.response(delayed, 202)["id"], reserved)

        if submit_before_rollback:
            finish_upload()
        jobs = {j["id"]: j["status"] for j in self.get()["imports"]}
        self.assertEqual((jobs[reserved], jobs[b]), ("queued" if submit_before_rollback else "uploading", "queued"))
        self.advance[0].set()
        self.assert_live(1, self.a)
        self.lab.rollback()
        if not submit_before_rollback:
            finish_upload()
        self.resume.set()  # Both queued analyses start only after rollback.
        self.wait_for(lambda s: all(j["status"] in ("done", "error") for j in s["imports"]))
        self.upload("C.mp4", b"C")
        state = self.wait_for(lambda s: all(j["status"] in ("done", "error") for j in s["imports"]))
        self.assertTrue(all(j["status"]=="done" for j in state["imports"]), state["imports"])
        clips = {c["name"]: c for c in state["clips"]}
        for name, expected in [("A-prime.mp4", self.a), ("B.mp4", self.b), ("C.mp4", self.a)]:
            with self.subTest(name=name):
                rows = self.get(clips[name]["trace"])["rows"]
                self.assertEqual([(r["digest"], r["state"], r["step_pts"]) for r in rows],
                                 [(*expected, 0.0), (*expected, 0.1)])
        self.live("stop")
        self.advance[1].set()

    def test_live_a_and_reserved_imports(self):
        self.run_import_sequence(submit_before_rollback=False)

    def test_import_is_pinned_before_body_submission(self):
        # A submit-time lookup would incorrectly give A-prime the candidate.
        self.run_import_sequence(submit_before_rollback=True)

    def test_candidate_live_survives_rollback(self):
        self.lab.select(self.compare())
        self.live("start")
        self.assert_live(0, self.b)
        self.lab.rollback()
        self.advance[0].set()
        self.assert_live(1, self.b)
        self.live("stop")
        self.advance[1].set()
