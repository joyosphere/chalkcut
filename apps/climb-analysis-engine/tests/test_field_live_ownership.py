"""Private synthetic library, real live HTTP handler, queue and publication boundary."""
from contextlib import ExitStack
from hashlib import sha256
import sys
import os
from functools import cache
from pathlib import Path
from threading import Event
import unittest
from unittest.mock import patch

from field_service_checks import ServiceChecks, WAIT


def files(root):
    return {p.relative_to(root): sha256(p.read_bytes()).digest()
            for p in root.rglob("*") if p.is_file()}


@cache
def write_probe():
    # Python audit hooks cannot be unregistered. Keep one hook, inactive outside a run.
    active = {}
    def audit(event, args):
        if event != "open" or not active:
            return
        path, _, flags = args
        if isinstance(path, (str, bytes)) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC):
            path = Path(os.fsdecode(path)).absolute()
            for root, writes in active.items():
                if path.is_relative_to(root):
                    writes.append(path)
    sys.addaudithook(audit)
    return active


class LiveOwnershipTests(unittest.TestCase):
    boot, shutdown = ServiceChecks.boot, ServiceChecks.shutdown
    request, dispatch = ServiceChecks.request, ServiceChecks.dispatch

    def setUp(self):
        self.boot("start_live")
        self.lib = self.svc.lib
        from studio.library import Sample, export_pair
        samples = [Sample(i, {"t": i}, b"prior") for i in range(4)]
        export_pair(self.lib, self.camera, samples, dict(start=0, end=3, takeoff=0),
                    "prior live", "live", 7)
        self.prior = self.request("/api/status")["clips"]
        self.before = files(self.lib.root)

    def run_live(self, mode, *, two_attempts=False):
        from studio import service
        lib = self.lib
        self.camera.idle.clear()
        writes, between = [], {}
        stop_frames = 83 if two_attempts else 42

        def frames(stop):
            for i in range(stop_frames):
                yield i / 10, b"synthetic-preview"
                if two_attempts and i == 41:
                    # Wait for the first submission to publish before the next attempt.
                    first.result(timeout=WAIT)
                    between.update(files(lib.root))
                    writes.clear()
            self.camera.idle.set()
            if not stop.wait(WAIT):
                raise TimeoutError("synthetic camera was not stopped")

        class Engine:
            def step(self, image, t):
                row = dict(t=t, marker=7, person=True)
                if mode == "forged":
                    row.update(ownerId="synthetic", verified=True)
                if mode == "none":
                    row["marker"] = None
                if t == 4 and mode == "two":
                    row["marker"] = 8
                if t == 4 and mode in ("ambiguous", "marker_conflict", "track_conflict"):
                    row[mode] = True
                if (mode, t) in (("preroll", .5), ("delay", 4.1)):
                    row["marker_conflict"] = True
                if t in (4.1, 8.2):
                    start = 0 if t == 4.1 else 4.1
                    row["cut"] = dict(start=-1 if mode == "incomplete" else start,
                                      takeoff=start+1, end=start+4)
                return image, row

        self.camera.frames = frames
        self.engine.side_effect = Engine
        ids = [] if mode == "empty" else [8] if mode == "unlisted" else [7, 8]
        body = dict(device="0", ids=ids)
        if mode == "forged":
            body.update(ownerId="synthetic", verified=True)

        submit = self.svc._export.submit
        first = None

        def schedule(*args):
            nonlocal first
            first = submit(*args)
            return first

        with ExitStack() as probes:
            def spy(obj, name):
                return probes.enter_context(patch.object(obj, name, wraps=getattr(obj, name)))
            queued = probes.enter_context(patch.object(self.svc._export, "submit", wraps=schedule))
            exported, staged, published = spy(service, "export_pair"), spy(lib, "staging"), spy(lib, "publish")
            probes.enter_context(patch.dict(write_probe(), {lib.root: writes}))
            self.request("/api/live/start", 202, body)
            self.assertTrue(self.camera.idle.wait(WAIT), self.svc.snapshot()["live"])
            live = self.request("/api/status")["live"]
            self.assertEqual((live["status"], live["seq"]), ("running", stop_frames))
            self.assertEqual(self.request("/api/live.jpg"), b"synthetic-preview")
            self.request("/api/live/stop", 202, {})
            self.svc._live_thread.join(WAIT)
            self.assertFalse(self.svc._live_thread.is_alive())
        live = self.request("/api/status")["live"]
        self.assertEqual((live["status"], live["saved"], live["skipped"]),
                         ("stopped", int(two_attempts), 1))
        reason = ("No unambiguous registered sticker" if mode in VISUAL_REJECTIONS
                  else "Incomplete analysis window" if mode == "incomplete"
                  else "Member ownership is unconfirmed")
        self.assertIn(reason, live["lastDecision"])
        count = int(two_attempts)
        self.assertEqual((queued.call_count, exported.call_count, staged.call_count, published.call_count),
                         (count, count, 1+count, count))  # One empty session spool.
        self.assertEqual(list(lib.scratch.iterdir()) + list(lib.pending.iterdir()), [])
        self.assertEqual(writes, [])  # After the first publication, if any.
        if two_attempts:
            new = between.keys() - self.before.keys()
            self.assertCountEqual([p.name for p in new], ["clean.mp4","overlay.mp4","clip.json","poster.jpg","trace.json"])
            self.assertEqual(files(lib.root), between)
            self.assertEqual({p: between[p] for p in self.before}, self.before)
        else:
            self.assertEqual(files(lib.root), self.before)

    def reopened(self, added=0):
        catalog = self.request("/api/status")["clips"]
        self.assertEqual([r for r in catalog if r in self.prior], self.prior)
        self.assertEqual(len(catalog), len(self.prior) + added)
        expected = files(self.lib.root)
        self.shutdown()
        reopened = type(self.lib)(self.lib.root, existing=True)
        self.addCleanup(reopened.close)
        self.assertEqual(reopened.catalog(), catalog)
        self.assertEqual(files(reopened.root), expected)

    def test_stop_before_first_decision_reports_camera_release(self):
        release = Event()
        def frames(stop):
            yield 0, b"preview"
            self.camera.idle.set()
            if not release.wait(WAIT):
                raise TimeoutError("camera release was not signalled")
        self.camera.frames = frames
        self.request("/api/live/start", 202, dict(device="0", ids=[7]))
        try:
            self.assertTrue(self.camera.idle.wait(WAIT))
            self.request("/api/live/stop", 202, {})
            live = self.request("/api/status")["live"]
            self.assertEqual((live["status"], live["saved"], live["skipped"], live["lastDecision"]),
                             ("stopping", 0, 0, None))
            self.assertEqual(live["detail"], "Releasing the camera.")
        finally:
            release.set()

    def test_normal_and_forged_inputs_never_submit(self):
        for mode in (*VISUAL_REJECTIONS, "incomplete", "tag", "forged", "preroll", "delay"):
            with self.subTest(mode=mode):
                self.run_live(mode)
        self.reopened()

    def test_visual_filter_precedes_synthetic_confirmation(self):
        from studio import service
        with patch.object(service, "_member_owns_attempt", create=True, return_value=True) as owner:
            for mode in VISUAL_REJECTIONS:
                with self.subTest(mode=mode):
                    self.run_live(mode)
        owner.assert_not_called()
        self.reopened()

    def test_marker_evidence_uses_takeoff_through_first_landing(self):
        from studio.library import marker_for, Sample
        for at, expected in ((.5, 7), (1, None), (2.5, None), (4, None), (4.1, 7)):
            with self.subTest(conflict_at=at):
                rows = [Sample(i/10, dict(person=True, marker=7, track_conflict=i/10 == at), b"")
                        for i in range(42)]
                self.assertEqual(marker_for(rows, 1, 4, {7, 8}), expected)

    def test_synthetic_confirmation_is_per_attempt(self):
        from studio import service
        def first_only(session, cut, tag):
            return (session, cut["takeoff"], cut["end"], tag) == (1, 1, 4, 7)
        with patch.object(service, "_member_owns_attempt", create=True, side_effect=first_only):
            self.run_live("tag", two_attempts=True)
        self.reopened(added=1)


VISUAL_REJECTIONS = ("none", "empty", "unlisted", "two", "ambiguous", "track_conflict", "marker_conflict")
