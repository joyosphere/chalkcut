"""Exercise the actual local HTTP handler, service, queue and catalog without a socket."""
from concurrent.futures import Future, ThreadPoolExecutor
from hashlib import sha256
from importlib.util import find_spec
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Condition, Event, Thread
from types import SimpleNamespace
from unittest.mock import Mock, patch
import json
import shutil
import signal
import unittest
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
MEMBER = ROOT / "studio/service.py"
# Sealed service at 53df25ade5dfa8fb67fecd7e8eaa6d9dbc89ae61 (13772 bytes):
# d0f7eae32d5b44351dfda41d3c1107409883d565a40b38c74c34092cdeb11129
# EB2w round 1 at 5c188e6 (14062 bytes):
# ae2ebd97869cf9d9e9d5721e9831cdb5cafcfaf5abf6783613a9298581125572
# Before ER3c1 (15032 bytes): 46258a4b242f0ddb17290e850b45ebf895141bbbaae2d4a100e072b587a91ee3
# Before ER3c2: 96e1e30741b2c3c194d9c63b80810548f08a0bffa939b312114a491839991773
# Before ER2d (18424 bytes): dcb31bf8a08a23dce557946d117c018a74285f53ac4f60c3320ac09b874aaf21
# ER2d2 before review (18537 bytes): 5044fde655f414bf61bf6e566544b0f44b74500a712d72cb23314decbfcd8988
# Before the opt-in owned MOV preview (18597 bytes): ae91ae14bbaab51dd550119c9858751ca88087a49d705942c6546298996f4d63
# Before the owned MOV shutdown repair (22520 bytes): 7ba409f0689115b79ee1dfdc0353009d8da719d8f6c105cc409f2323b1f65cea
REPAIRED_SERVICE_DIGEST = "254abd86a89356bd6d0d5395598b1322c74227d52263b7f80d3cb9a797ad8e07"
WAIT = 5


class Source:
    width, height, fps = 32, 24, 10

    def __init__(self, frame, duration=3, live=False):
        self.frame, self.duration, self.live = frame, duration, live
        self.idle = Event()
        self.close = Mock()
        self.finish_capture = Mock()

    def frames(self, stop):
        for t in range(4):
            yield float(t), self.frame
        # The consumer has finished processing the last frame, including its cut.
        if self.live:
            self.idle.set()
            if not stop.wait(WAIT):
                raise TimeoutError("synthetic camera was not stopped")

    def stamped_frames(self, stop, *, max_gap_us, require_continuous):
        from engine_lab.source_clock import SourceClock
        from studio.file_clock import FileFrame
        clock = SourceClock("service fixture", max_gap_us=max_gap_us)
        n = 0
        for end, frame in self.frames(stop):
            while n <= round(end * 10):
                stamp = clock.observe(pts=n, timebase=(1, 10))
                yield FileFrame(n / 10, n, stamp, frame)
                n += 1

    def export_clean(self, start, end, path):
        path.write_bytes(self.frame)


class Inference:
    def step(self, frame, t):
        # No marker evidence. The same three-second window is fed to both paths.
        row = {"t": t, "person": True, "marker": None}
        if t == 3:
            row["cut"] = {"start": 0, "takeoff": 0, "end": 3}
        return frame, row


class Writer:
    def __init__(self, path):
        self.path = path

    def write(self, frame, t):
        self.path.write_bytes(frame)

    def close(self):
        pass


class ServiceChecks:
    """Mixed into the already tracked field server suite."""

    def test_repaired_service_bytes(self):
        data = MEMBER.read_bytes() if MEMBER.is_file() else b""
        self.assertEqual((len(data), sha256(data).hexdigest()), (27082, REPAIRED_SERVICE_DIGEST))

    def boot(self, required, duration=3):
        # Isolate optional codec imports, including during full unittest discovery.
        self.enterContext(patch.dict(sys.modules))
        for name in list(sys.modules):
            if name == "studio" or name.startswith("studio."):
                del sys.modules[name]
        sys.modules.update(cv2=SimpleNamespace(imdecode=lambda b, _: b, IMREAD_COLOR=1),
                           numpy=SimpleNamespace(frombuffer=lambda b, _: b, uint8=bytes))
        self.enterContext(patch.object(sys, "path", [str(ROOT), *sys.path]))
        from studio import library
        try:
            from studio import server, service
        except ModuleNotFoundError as exc:
            if exc.name != "studio.service":
                raise
            server = None
        cls = getattr(server, "Studio", None)
        self.assertTrue(callable(getattr(cls, required, None)), f"Handler requires Studio.{required}")
        self.assertIs(cls, service.Studio)
        self.handler = server.Handler
        self.camera = Source(b"camera", live=True)
        self.file = Source(b"import", duration)
        self.open_camera = Mock(return_value=self.camera)
        self.open_file = Mock(return_value=self.file)
        self.engine = Mock(side_effect=Inference)
        for mod in (library, service):
            self.enterContext(patch.object(mod, "DiagnosticVideo", Writer))
        self.enterContext(patch.object(service, "encode_preview", lambda image: (image, image)))
        self.enterContext(patch.object(service.shutil, "disk_usage", return_value=SimpleNamespace(free=8*1024**3)))
        root = self.enterContext(TemporaryDirectory())
        self.svc = cls(library.Library(root), camera_factory=self.open_camera,
                       engine_factory=self.engine, file_factory=self.open_file)
        self.closed = False
        self.addCleanup(self.shutdown)
        self.terminal = Condition()
        self.finished_jobs = set()
        update = self.svc.job

        def notify(jid, **fields):
            update(jid, **fields)
            if fields.get("status") in ("done", "error"):
                with self.terminal:
                    self.finished_jobs.add(jid)
                    self.terminal.notify_all()
        self.enterContext(patch.object(self.svc, "job", notify))

    def shutdown(self):
        if not self.closed:
            self.closed = True
            finished = Future()

            def close():
                try:
                    finished.set_result(self.svc.close())
                except Exception as exc:
                    finished.set_exception(exc)
            t = Thread(target=close, daemon=True)
            t.start()
            t.join(WAIT)
            self.assertFalse(t.is_alive(), "service close did not finish")
            finished.result(timeout=0)
            self.assertFalse(self.svc._importer.is_alive())
            self.assertTrue(self.svc.lib.lockfile.closed)

    def dispatch(self, path, body, content, extra, stream, sendall):
        method = "GET" if body is None else "POST"
        payload = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else b""
        header = (f"{method} {path} HTTP/1.1\r\nHost: localhost:8746\r\nConnection: close\r\n"
                  f"Content-Type: {content}\r\nContent-Length: {len(payload)}\r\n{extra}\r\n").encode()
        transport = SimpleNamespace(makefile=lambda *_: stream(header + payload),
                                    sendall=sendall, settimeout=lambda _: None)
        self.handler(transport, ("127.0.0.1", 1), SimpleNamespace(server_port=8746, studio=self.svc))

    def request(self, path, status=200, body=None, content="application/json", extra="",
                *, stream=BytesIO):
        output = BytesIO()
        self.dispatch(path, body, content, extra, stream, output.write)
        head, _, data = output.getvalue().partition(b"\r\n\r\n")
        self.assertEqual(head.split()[1], str(status).encode(), data)
        return json.loads(data) if b"application/json" in head else data

    def wait_for_terminal(self, jid):
        with self.terminal:
            self.assertTrue(self.terminal.wait_for(lambda: jid in self.finished_jobs, timeout=WAIT),
                            f"import {jid} never reached a terminal state")

    def synthetic_dispatch(self, *args, **kwargs):
        with patch("studio.server._field_import_allowed", return_value=True):
            return self.dispatch(*args, **kwargs)

    def synthetic_request(self, *args, **kwargs):
        with patch("studio.server._field_import_allowed", return_value=True):
            return self.request(*args, **kwargs)

    def upload(self, data=b"fixture", filename="synthetic.MP4"):
        previous = len(self.svc.snapshot()["imports"])
        with patch("studio.server._field_import_allowed", return_value=True):
            response = self.request("/api/import", 202, data, "video/mp4", f"X-Filename: {filename}\r\n")
        self.wait_for_terminal(response["id"])
        jobs = self.request("/api/status")["imports"]
        self.assertEqual(len(jobs), previous + 1)
        job = jobs[0]
        self.assertEqual(job["id"], response["id"])
        return job

    def test_upload_ignores_another_jobs_completion(self):
        self.boot("submit_import")
        earlier = self.svc.reserve_import("earlier.mp4")

        def hold_current(_item):
            # The current job stays queued; only the earlier job finishes.
            self.svc.job(earlier, status="done")

        with patch.object(self.svc._inbox, "put", hold_current), patch(__name__ + ".WAIT", 0):
            with self.assertRaisesRegex(AssertionError, "never reached a terminal state"):
                self.upload()
        current, previous = self.svc.snapshot()["imports"]
        self.assertEqual((current["status"], previous["status"]), ("queued", "done"))

    def test_import_reservations_and_snapshot_isolation(self):
        self.boot("reserve_import")
        with self.assertRaises(ValueError):
            self.svc.reserve_import("invalid.txt")
        first = self.svc.reserve_import(r"fixtures/nested\ first.MOV ")
        self.svc.reserve_import("second.mp4")
        self.svc.reserve_import("third.mkv")
        with self.assertRaisesRegex(RuntimeError, "full"):
            self.svc.reserve_import("fourth.mov")
        snap = self.svc.snapshot()
        snap["imports"][-1]["name"] = "changed"
        snap["live"]["meta"]["changed"] = True
        status = self.request("/api/status")
        self.assertEqual(status["live"]["meta"], {})
        job = status["imports"][-1]
        self.assertEqual((job["id"], job["name"], job["status"]), (first, "first.MOV", "uploading"))
        self.svc.job(first, status="error")
        self.assertNotEqual(self.svc.reserve_import("fourth.mov"), first)

    def test_process_exit_reclaims_stalled_uploads(self):
        child = ROOT / "tests/field_shutdown_child.py"
        for mode, size in (("body", 1024**2), ("handoff", 1024**2+1)):
            with self.subTest(mode=mode), TemporaryDirectory() as root:
                proc = subprocess.run([sys.executable, "-B", child, mode, root],
                                      capture_output=True, text=True, timeout=WAIT)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertIn(f"staged {size}\n", proc.stdout)
                self.assertEqual(list((Path(root) / ".work").iterdir()), [])

    def test_shutdown_during_upload_rejects_complete_copy(self):
        self.boot("submit_import")
        self.assertEqual(self.upload()["status"], "done")
        catalog = self.svc.lib.catalog()
        original = Path(self.enterContext(TemporaryDirectory())) / "caller.mp4"
        original.write_bytes(b"synthetic upload")
        shutdown = self.shutdown

        class ClosingBody(BytesIO):
            def read(self, size):
                shutdown()  # Headers were parsed; the importer exits before the body returns.
                return super().read(size)

        reply = self.synthetic_request("/api/import", 409, original.read_bytes(), "video/mp4",
                             f"X-Filename: {original}\r\n", stream=ClosingBody)
        job = self.svc.snapshot()["imports"][0]
        self.assertEqual((job["status"], job["detail"]), ("error", reply["error"]))
        self.assertIn("shutting down", reply["error"])
        self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])
        self.assertEqual(original.read_bytes(), b"synthetic upload")
        self.assertEqual(self.svc.lib.catalog(), catalog)
        for entry in catalog:
            self.assertEqual(self.request(entry["poster"]), b"import")
        self.open_file.assert_called_once()  # Only the earlier successful upload.

    def test_shutdown_after_handoff_drains_accepted_copy(self):
        self.boot("submit_import")
        publishing, resume = Event(), Event()
        lock, enqueue = self.svc._lock, self.svc._inbox.put

        class ContentionGate:
            def __enter__(self):
                if not lock.acquire(blocking=False):
                    resume.set()  # close tried to enter while submit still owns the lock.
                    lock.acquire()

            def __exit__(self, *_):
                lock.release()

        def put(item):
            if item is not None:
                self.assertEqual(item[1].read_bytes(), b"accepted")
                publishing.set()
                self.assertTrue(resume.wait(WAIT), "shutdown never reached handoff")
            enqueue(item)
            if item is None:
                resume.set()  # An unguarded close would publish its sentinel first.

        def close_at_handoff():
            self.assertTrue(publishing.wait(WAIT), "submission never reached handoff")
            self.shutdown()

        with patch.object(self.svc, "_lock", ContentionGate()), patch.object(self.svc._inbox, "put", put):
            with ThreadPoolExecutor(max_workers=1) as pool:
                closed = pool.submit(close_at_handoff)
                reply = self.synthetic_request("/api/import", 202, b"accepted", "video/mp4", "X-Filename: caller.mp4\r\n")
                closed.result(timeout=WAIT)
        job, = self.svc.snapshot()["imports"]
        self.assertTrue(self.svc._inbox.empty(), "importer exited with an unconsumed item")
        self.assertEqual(job["id"], reply["id"])
        self.assertIn(job["status"], ("error", "done"))
        if job["status"] == "error":
            self.assertEqual(job["detail"], "Import stopped.")
        self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])

    def test_response_write_failure_does_not_abort_handed_off_import(self):
        self.boot("submit_import")
        payload = b"complete synthetic upload"
        resume = Event()

        def open_copy(path):
            if not resume.wait(WAIT):
                raise TimeoutError("handler did not return after the response write failed")
            self.assertEqual(path.read_bytes(), payload)
            return self.file

        self.open_file.side_effect = open_copy
        inbox = self.svc._inbox
        with (patch.object(inbox, "put", wraps=inbox.put) as enqueue,
              patch.object(self.svc, "abort_upload", wraps=self.svc.abort_upload) as abort):
            def disconnect(headers):
                self.assertEqual(headers.split(b"\r\n", 1)[0].split()[1], b"202")
                enqueue.assert_called_once()
                raise BrokenPipeError("client disconnected during response write")

            sendall = Mock(side_effect=disconnect)
            try:
                self.synthetic_dispatch("/api/import", payload, "video/mp4", "X-Filename: caller.mp4\r\n",
                              BytesIO, sendall)
            finally:
                resume.set()
            sendall.assert_called_once()
            abort.assert_not_called()
            enqueue.assert_called_once()
            jid, staged = enqueue.call_args.args[0]
            self.wait_for_terminal(jid)

        self.shutdown()  # Join the importer before checking call counts and cleanup.
        job, = self.svc.snapshot()["imports"]
        self.assertEqual((job["id"], job["status"], job["clips"]), (jid, "done", 1))
        self.open_file.assert_called_once_with(staged)
        self.file.close.assert_called_once_with()
        self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])

    def test_incomplete_upload_during_shutdown_is_still_a_read_error(self):
        self.boot("submit_import")
        shutdown = self.shutdown

        class TruncatedBody(BytesIO):
            def read(self, size):
                if self.tell() == len(self.getvalue()) - 1:
                    if stopping:
                        shutdown()
                    return b""
                return super().read(size - 1)

        for stopping in (False, True):
            with self.subTest(stopping=stopping):
                reply = self.synthetic_request("/api/import", 400, b"partial", "video/mp4",
                                     "X-Filename: caller.mp4\r\n", stream=TruncatedBody)
                self.assertEqual(reply, {"error": "Could not read the complete file."})
                job = self.svc.snapshot()["imports"][0]
                self.assertEqual((job["status"], job["detail"]), ("error", "Local upload interrupted."))
                self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])
                self.open_file.assert_not_called()

    def test_live_preview_is_independent_of_operator_import_and_review(self):
        self.boot("start_live")
        before = self.request("/api/status")
        self.assertEqual((before["live"]["status"], before["imports"], before["clips"]), ("stopped", [], []))
        self.request("/api/live.jpg", 204)
        self.open_camera.assert_not_called()
        self.engine.assert_not_called()
        self.request("/api/live/start", 202, {"device": "1", "ids": [2]})
        self.assertTrue(self.camera.idle.wait(WAIT), "no completed live window")
        live = self.request("/api/status")["live"]
        self.assertEqual((live["status"], live["row"]["t"], live["session"], live["seq"]), ("running", 3, 1, 4))
        self.assertEqual((live["saved"], live["skipped"]), (0, 1))
        self.assertIn("No unambiguous registered sticker", live["lastDecision"])
        self.assertEqual(self.svc.preview_packet(), (b"camera", 1, 4, 3))
        job = self.upload()
        self.assertEqual((job["status"], job["clips"], job["progress"]), ("done", 1, 1))
        catalog = self.request("/api/status")["clips"]
        self.assertCountEqual([r["kind"] for r in catalog], ["source-review", "clip"])
        for r in catalog:
            self.assertEqual((r["ownership"], r["markerId"], r["source"]), ("operator-only", None, "import"))
            self.assertEqual(self.request(r["poster"]), b"import")
        self.assertEqual(self.request("/api/status")["live"], live)
        self.assertEqual(self.request("/api/live.jpg"), b"camera")
        self.request("/api/live/stop", 202, {})
        self.svc._live_thread.join(WAIT)
        self.assertFalse(self.svc._live_thread.is_alive())
        after = self.request("/api/status")
        self.assertEqual((after["live"]["status"], after["live"]["row"]), ("stopped", None))
        self.assertEqual(after["clips"], catalog)
        self.request("/api/live.jpg", 204)
        self.camera.finish_capture.assert_called_once_with()
        self.camera.close.assert_called_once_with()
        self.shutdown()
        self.file.close.assert_called_once_with()
        self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])

    def check_import_boundary(self, ending, mode=0o500):
        self.boot("submit_import")
        from studio import library, service

        lib = self.svc.lib

        def published_bytes():
            return {p.relative_to(lib.clips): p.read_bytes()
                    for p in lib.clips.rglob("*") if p.is_file()}

        self.assertEqual(self.upload()["status"], "done")  # Distinct, earlier successful job.
        deferred = ending in ("last-pass", "after-error")
        with_live = deferred or ending in ("rollback", "permissions", "reopen-success")
        if with_live:
            samples = [library.Sample(i, {"t": i}, b"live") for i in range(4)]
            library.export_pair(lib, self.camera, samples, {"start": 0, "end": 3, "takeoff": 0},
                                "prior live", "live", 7)
        before, prior = published_bytes(), lib.catalog()
        self.assertCountEqual([r["kind"] for r in prior], ["clip", "source-review"] + ["clip"] * with_live)
        if with_live:
            self.assertEqual(len(before), 14)
        prior_ids = {r["id"] for r in prior}
        original = Path(self.enterContext(TemporaryDirectory())) / "caller.mp4"
        original.write_bytes(b"new synthetic input")
        source = Source(b"next job", duration=10 if ending == "short" else 6)
        self.open_file.return_value = source
        seen = {}
        candidate_ids = set()

        def visibility():
            status = self.svc.snapshot()
            dirs = {d.name for d in lib.clips.iterdir()} - prior_ids
            # Include private candidates: guessing their exact ID must not retrieve an asset.
            candidate_ids.update(dirs | {p.parent.name for p in lib.scratch.rglob("poster.jpg")})
            return (status["clips"], dirs, status["imports"][0]["clips"],
                    [(cid, n) for cid in candidate_ids for n in library.NAMES.values() if lib.asset(cid, n)])

        def frames(stop):
            for t in range(7):
                yield float(t), source.frame
            seen["boundary"] = visibility()  # Final frame consumed; reader has not returned.
            if ending == "decode":
                raise RuntimeError("late decoder failure")
            if ending == "stop":
                stop.set()

        class Cuts(Inference):
            def step(self, frame, t):
                frame, row = super().step(frame, t)
                if ending == "no-cut":
                    row.pop("cut", None)
                elif t == 6:
                    row["cut"] = {"start": 3, "takeoff": 3, "end": 6}
                return frame, row

        def close_review():
            if ending == "writer":
                raise OSError("review close failed")

        if ending == "source":
            source.close.side_effect = OSError("source close failed")
        if ending == "late-stop":
            source.close.side_effect = self.svc.shutdown_request.set

        real_replace = library.os.replace
        moved, recovery_errors = [], []
        denied_moves, denied_deletes = [], []
        if deferred or ending == "permissions":
            self.addCleanup(lib.clips.chmod, 0o700)
        real_remove = lib._remove_clip

        def recovery_fault(path):
            if ending == "rollback" and Path(path).parent == lib.clips and Path(path).name in moved and not recovery_errors:
                recovery_errors.append(path)
                raise OSError("temporary recovery error")

        def remove(cid):
            path = lib.clips / cid
            recovery_fault(path)
            try:
                return real_remove(cid)
            except PermissionError:
                if Path(path).parent == lib.clips:
                    denied_deletes.append(Path(path).name)
                    if ending == "permissions":
                        lib.clips.chmod(0o700)  # Storage recovers before publish sees this error.
                raise

        def move(src, dst, **kwargs):
            source, target = src, dst
            if kwargs.get("src_dir_fd") == lib._clips_fd:
                src = lib.clips / src
            if kwargs.get("dst_dir_fd") == lib._clips_fd:
                dst = lib.clips / dst
            recovery_fault(src)
            if Path(dst).parent == lib.clips:
                if ending in ("publish", "rollback") and len(moved) == 2:
                    raise OSError("review move failed")
                if (deferred or ending == "permissions") and len(moved) == 2:
                    lib.clips.chmod(mode)
            try:
                real_replace(source, target, **kwargs)
            except PermissionError:
                denied_moves.append((Path(src), Path(dst)))
                if ending == "last-pass" and len(denied_moves) == 4:
                    lib.clips.chmod(0o700)  # First reverse rename of the last recovery pass.
                raise
            if Path(dst).parent == lib.clips:
                moved.append(Path(dst).name)

        source.frames = frames
        self.engine.side_effect = Cuts
        with patch.object(library.os, "replace", move), patch.object(lib, "_remove_clip", remove), patch.object(
            service, "DiagnosticVideo", side_effect=lambda path: SimpleNamespace(
                write=Writer(path).write, close=close_review)
        ):
            job = self.upload(original.read_bytes(), original)
        if ending == "after-error":
            self.assertEqual((job["status"], job["clips"]), ("error", 0))
            lib.clips.chmod(0o700)
        if deferred:
            self.assertEqual(lib.catalog(), prior)
            self.assertTrue(all(lib.asset(cid, n) is None for cid in moved for n in library.NAMES.values()))
        elif with_live and ending != "reopen-success":
            with self.subTest(boundary="before reopen"):
                self.assertEqual(visibility(), (prior, set(), 0, []))
                self.assertEqual(published_bytes(), before)
        if ending == "reopen-success":
            committed, committed_bytes = lib.catalog(), published_bytes()
            self.assertEqual(len(committed), 6)
            self.assertEqual([r for r in committed if r["id"] in prior_ids], prior)
            self.assertEqual({p: committed_bytes[p] for p in before}, before)
        self.shutdown()
        source.close.assert_called_once_with()
        self.assertFalse(self.open_file.call_args.args[0].exists())
        self.open_camera.assert_not_called()
        self.assertEqual(list(lib.scratch.iterdir()), [])
        self.assertEqual(original.read_bytes(), b"new synthetic input")
        with self.subTest(boundary="before EOF"):
            self.assertEqual(seen["boundary"], (prior, set(), 0, []))

        errors = {"decode": "late decoder", "stop": "Import stopped", "short": "Source ended before",
                  "writer": "review close", "source": "source close", "late-stop": "Import stopped", "publish": "review move",
                  "rollback": "review move", "permissions": "Permission denied"}
        if deferred:
            errors[ending] = "Permission denied"
            self.assertEqual(len(denied_moves), 4 if ending == "last-pass" else 5)
            self.assertEqual(denied_deletes, moved)
            self.assertEqual(len(moved), 2)
        if ending == "rollback":
            self.assertEqual(len(recovery_errors), 1)
        if ending == "permissions":
            self.assertEqual(len(moved), 2)
            self.assertEqual([dst.parent == lib.clips for _, dst in denied_moves], [True, False, False])
            self.assertCountEqual([src.name for src, _ in denied_moves[1:]], moved)
            self.assertEqual(denied_deletes, [moved[0]])
        if with_live:
            reopened = library.Library(lib.root)
            try:
                if ending == "reopen-success":
                    self.assertEqual(reopened.catalog(), committed)
                    self.assertEqual(published_bytes(), committed_bytes)
                    self.assertTrue(all(reopened.asset(r["id"], "poster.jpg") for r in committed))
                    self.assertEqual((job["status"], job["clips"]), ("done", 2))
                    return
                self.assertEqual(reopened.catalog(), prior)
                self.assertEqual({d.name for d in reopened.clips.iterdir()}, prior_ids)
                self.assertFalse(any(reopened.asset(cid, n) for cid in candidate_ids for n in library.NAMES.values()))
                self.assertEqual(published_bytes(), before)
            finally:
                reopened.close()
        if ending in errors:
            self.assertIn(errors[ending], job["detail"])
            self.assertEqual((job["status"], job["clips"]), ("error", 0))
            self.assertEqual(visibility(), (prior, set(), 0, []))
            self.assertEqual(published_bytes(), before)
            if ending in ("publish", "rollback"):
                self.assertEqual(len(moved), 2)  # Both moves succeeded before the injected failure.
            self.assertTrue(all(lib.asset(cid, n) is None for cid in moved for n in library.NAMES.values()))
        else:
            count = 0 if ending == "no-cut" else 2
            self.assertEqual((job["status"], job["clips"]), ("done", count))
            new = [r for r in lib.catalog() if r["id"] not in prior_ids]
            self.assertCountEqual([r["kind"] for r in new], ["clip"] * count + ["source-review"])
            for r in new:
                self.assertEqual((r["source"], r["ownership"], r["markerId"]), ("import", "operator-only", None))
                for key, name in library.NAMES.items():
                    path = lib.asset(r["id"], name)
                    if key == "clean" and r["kind"] == "source-review":
                        self.assertIsNone(path)
                    else:
                        self.assertTrue(path.read_bytes())
                if r["kind"] == "source-review":
                    trace = json.loads(lib.asset(r["id"], "trace.json").read_bytes())
                    self.assertEqual((len(trace["cuts"]), trace["rows"][-1]["t"]), (count, 6))
            after = published_bytes()
            self.assertEqual({p: after[p] for p in before}, before)

    def test_import_publishes_only_after_valid_eof(self):
        self.check_import_boundary("eof")

    def test_import_without_cuts_publishes_full_review(self):
        self.check_import_boundary("no-cut")

    def test_short_failure_keeps_only_prior_success(self):
        self.check_import_boundary("short")

    def test_decode_failure_keeps_only_prior_success(self):
        self.check_import_boundary("decode")

    def test_stop_failure_keeps_only_prior_success(self):
        self.check_import_boundary("stop")

    def test_stop_after_source_close_prevents_publication(self):
        self.check_import_boundary("late-stop")

    def test_writer_failure_keeps_only_prior_success(self):
        self.check_import_boundary("writer")

    def test_source_failure_keeps_only_prior_success(self):
        self.check_import_boundary("source")

    def test_publish_failure_keeps_only_prior_success(self):
        self.check_import_boundary("publish")

    def test_permission_restored_during_rollback_leaves_no_public_candidates(self):
        self.check_import_boundary("permissions")

    def test_read_only_until_last_rename_recovers_before_indexing(self):
        self.check_import_boundary("last-pass", 0o500)

    def test_no_access_until_last_rename_recovers_before_indexing(self):
        self.check_import_boundary("last-pass", 0o000)

    def test_read_only_until_failed_job_returns_recovers_before_indexing(self):
        self.check_import_boundary("after-error", 0o500)

    def test_no_access_until_failed_job_returns_recovers_before_indexing(self):
        self.check_import_boundary("after-error", 0o000)

    def test_completed_batch_survives_first_reopen(self):
        self.check_import_boundary("reopen-success")

    def test_transient_rollback_failure_preserves_reopened_catalog(self):
        self.check_import_boundary("rollback")

    def check_shutdown_signal(self, publish_first):
        self.boot("submit_import")
        from studio import library, server
        lib = self.svc.lib
        reached, resume = Event(), Event()

        def pause():
            reached.set()
            if not resume.wait(WAIT):
                raise TimeoutError("signal handler blocked on the importer")

        def frames(stop):
            yield from Source(b"next").frames(stop)
            if not publish_first:
                pause()  # Last frame consumed, but EOF has not returned.

        self.file.frames = frames
        replace = library.os.replace

        def move(src, dst, **kwargs):
            replace(src, dst, **kwargs)
            if kwargs.get("dst_dir_fd") == lib._clips_fd:
                dst = lib.clips / dst
            if publish_first and Path(dst).parent == lib.clips and not reached.is_set():
                pause()  # The first item moved; the importer still owns the publication lock.

        def serve(*args, **kwargs):
            self.request("/api/live/stop", 202, {})  # Camera stop must not cancel the import.
            reply = self.synthetic_request("/api/import", 202, b"next", "video/mp4", "X-Filename: next.mp4\r\n")
            self.assertTrue(reached.wait(WAIT))
            try:
                signal.raise_signal(signal.SIGINT if publish_first else signal.SIGTERM)
            finally:
                resume.set()
            self.wait_for_terminal(reply["id"])  # Before server.main() finally closes the service.

        http = Mock(server_port=0)
        http.serve_forever.side_effect = http.handle_request.side_effect = serve
        for sig in (signal.SIGINT, signal.SIGTERM):
            self.addCleanup(signal.signal, sig, signal.getsignal(sig))
        with (patch.object(server, "Library", return_value=lib), patch.object(server, "Studio", return_value=self.svc),
              patch.object(server, "HTTP") as listener, patch.object(sys, "argv", ["studio"]),
              patch.object(library.os, "replace", move), patch.object(server.os, "umask")):
            listener.return_value.__enter__.return_value = http
            server.main()
        self.closed = True
        job, = self.svc.snapshot()["imports"]
        self.assertEqual((job["status"], job["clips"]), ("done", 1) if publish_first else ("error", 0))
        self.assertCountEqual([r["kind"] for r in lib.catalog()], ["clip", "source-review"] if publish_first else [])
        self.assertCountEqual([p.name for p in lib.clips.iterdir()], [r["id"] for r in lib.catalog()])

    def test_signal_before_eof_prevents_publication(self):
        self.check_shutdown_signal(False)

    def test_signal_after_publication_starts_finishes_whole_batch(self):
        self.check_shutdown_signal(True)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                         "requires local FFmpeg, ffprobe and NumPy")
    def test_short_first_video_in_long_container_is_not_published(self):
        import numpy
        self.boot("submit_import")
        from studio import file_clock, media, service
        source = Path(self.enterContext(TemporaryDirectory())) / "two.mkv"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=32x24:r=10:d=2",
                        "-f", "lavfi", "-i", "color=blue:s=64x48:r=10:d=7", "-map", "0:v", "-map", "1:v",
                        "-disposition:v:0", "0", "-disposition:v:1", "default", "-c:v", "ffv1", source],
                       check=True, timeout=15)
        self.open_file.side_effect = media.FileSource
        with patch.object(file_clock, "np", numpy), patch.object(service, "encode_preview", lambda f: (b"x", b"y")):
            job = self.upload(source.read_bytes(), source.name)
        self.shutdown()
        self.assertEqual((job["status"], job["clips"]), ("error", 0))
        self.assertIn("Source ended before", job["detail"])
        self.assertEqual(self.svc.lib.catalog(), [])
        self.assertEqual(list(self.svc.lib.clips.iterdir()), [])
        self.assertEqual(list(self.svc.lib.scratch.iterdir()), [])
