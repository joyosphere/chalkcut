from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from importlib.util import find_spec
from threading import Event
import hashlib
import json
import os
import plistlib
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch
import warnings

from field_service_checks import ServiceChecks

LIBRARY = Path(__file__).resolve().parents[1] / "studio/library.py"
# Sealed member SHA-256: 275a9be1ef2765ff501dafb89b6c490be2e8dafc74cac62ab75af8b87bd73e03
# ER3c1 intentionally changes staging and publication.
# Before ER3c2: 5f4595a60bf11a33f925b13fcc9bcad31d9431a48ed80958b4066559d0078e31
# Before EF1: 8596511665d2af1a9d3a666da266604a40e88502273ed9cc8bc11c6c5cf654c0
# Before EF1d: d57c3e41d0ebf898fc15802c0f8c7bbd1c83dbab54cfa444dcfee00d8ff8fa3f
# Before EF1-read-retention: 2ee80f40e43a75998dbeaa5c9c780412eeae15bf83bc266767225b19d9a5a3bb
# Before expiry retry: 968374998239e67787ca071a580c3642fc676a3dab6f4a866e5f152515c38c42
# Before expiry retry R2: 0488ba5f41b8bd9ec9ab70d0142ffd72f8a2ebcf27f80ef9e48b118deea84f69
# Before expiry retry R3: 65fe8814cd29c3b6e62441461ab6442f0258b24cfeeed629a4922802838b308b
# Before the PyAV 19.1 codec context: b8f59b878b29b4c21eb247eeb2add401b6ff4a2110595438c4675e8c73e58650
LIBRARY_DIGEST = "306d93c0d7985f2df13df9d470f7b3dbb80d52e8e145267216d6b50f579eeecc"


class FieldLibraryTests(unittest.TestCase):
    boot, shutdown = ServiceChecks.boot, ServiceChecks.shutdown
    request, dispatch = ServiceChecks.request, ServiceChecks.dispatch

    if not hasattr(unittest.TestCase, "enterContext"):  # Python 3.10 HTTP fixture
        def enterContext(self, manager):
            stack = ExitStack()
            self.addCleanup(stack.close)
            return stack.enter_context(manager)

    upload = ServiceChecks.upload
    wait_for_terminal = ServiceChecks.wait_for_terminal

    def test_import_cleans_both_private_stages_through_owned_handles(self):
        self.boot("submit_import")
        lib = self.svc.lib
        owned, cleaned = [], []
        staging, walk = lib.staging, os.fwalk

        def observe_stage(*args, **kwargs):
            stage = staging(*args, **kwargs)
            if stage.parent == lib.scratch:
                owned.append(stage.stat().st_ino)
            return stage

        def observe_walk(top, *args, **kwargs):
            if top == "." and kwargs.get("dir_fd") is not None:
                cleaned.append(os.fstat(kwargs["dir_fd"]).st_ino)
            return walk(top, *args, **kwargs)

        with patch.object(lib, "staging", observe_stage), patch.object(os, "fwalk", observe_walk):
            self.assertEqual(self.upload()["status"], "done")
            self.shutdown()
        self.assertEqual(len(owned), 2)
        self.assertCountEqual(cleaned, owned)
        self.assertEqual(list(lib.scratch.iterdir()), [])

    def test_import_cleanup_preserves_unowned_directories(self):
        self.boot("snapshot")
        lib = self.svc.lib
        stage = lib.staging(import_cleanup=True)
        with tempfile.TemporaryDirectory() as tmp:
            other = Path(tmp) / stage.name
            other.mkdir()
            marker = other / "fixture"
            marker.write_bytes(b"independent")
            lib.discard_import_stage(other)
            lib.discard_import_stage(stage)
            self.assertFalse(stage.exists())
            self.assertEqual(marker.read_bytes(), b"independent")
        unregistered = lib.staging()
        lib.discard_import_stage(unregistered)
        self.assertTrue(unregistered.is_dir())

    def test_commit_refuses_replaced_clips_directory(self):
        self.boot("snapshot")
        lib = self.svc.lib
        stage = lib.staging()
        for name in ("poster.jpg", "clean.mp4", "overlay.mp4"):
            (stage / name).write_bytes(b"fixture")
        lib.clips.rename(lib.root / "detached")
        lib.clips.mkdir()
        with self.assertRaisesRegex(RuntimeError, "selected library"):
            lib.commit(stage, name="synthetic", source="file", start=0, end=4,
                       ownership="operator-only", marker=None, kind="clip", rows=[])
        self.assertEqual({item.name for item in stage.iterdir()},
                         {"poster.jpg", "clean.mp4", "overlay.mp4"})
        self.assertEqual(list(lib.clips.iterdir()), [])
        self.assertEqual(list((lib.root / "detached").iterdir()), [])
        self.assertEqual(lib.entries, {})

    def exercise_clips_swap(self, rollback):
        self.boot("snapshot")
        lib = self.svc.lib
        first, second = lib.staging(), lib.staging()
        (first / "poster.jpg").write_bytes(b"owned")
        detached = lib.root / "detached"
        replace = os.replace

        def move(src, dst, **kwargs):
            if kwargs.get("dst_dir_fd") == lib._clips_fd and Path(src).name == (second if rollback else first).name:
                lib.clips.rename(detached)
                lib.clips.mkdir()
                if rollback:
                    (lib.clips / first.name).mkdir()
                    (lib.clips / first.name / "poster.jpg").write_bytes(b"other")
                    raise OSError("second move failed")
            return replace(src, dst, **kwargs)

        records = [{"id": first.name}, {"id": second.name}]
        with patch("os.replace", move):
            if rollback:
                with self.assertRaisesRegex(OSError, "second move failed"):
                    lib.publish(first.parent, records)
                self.assertEqual((first / "poster.jpg").read_bytes(), b"owned")
                self.assertEqual((lib.clips / first.name / "poster.jpg").read_bytes(), b"other")
                self.assertFalse((detached / first.name).exists())
            else:
                lib.publish(first.parent, records)
                self.assertEqual(list(lib.clips.iterdir()), [])
                self.assertEqual((detached / first.name / "poster.jpg").read_bytes(), b"owned")

    def test_publish_move_stays_in_opened_clips(self):
        self.exercise_clips_swap(False)

    def test_rollback_stays_in_opened_clips(self):
        self.exercise_clips_swap(True)

    def test_closed_snapshot_never_deletes_from_working_directory(self):
        self.boot("snapshot")
        lib = self.svc.lib
        cid = self.synthetic_clip(lib, 0)["id"]
        self.shutdown()
        with tempfile.TemporaryDirectory() as tmp:
            sentinel = Path(tmp) / cid
            sentinel.mkdir()
            cwd = Path.cwd()
            try:
                os.chdir(tmp)
                self.assertEqual(lib.catalog(), [])
                self.assertTrue(sentinel.is_dir())
            finally:
                os.chdir(cwd)

    def test_closed_library_cannot_publish(self):
        self.boot("snapshot")
        lib = self.svc.lib
        stage = lib.staging()
        self.shutdown()
        with self.assertRaisesRegex(RuntimeError, "closed"):
            lib.publish(stage.parent, [{"id": stage.name}])

    def test_first_expiry_status_with_python310_rmtree(self):
        self.boot("snapshot")
        lib = self.svc.lib
        record = self.synthetic_clip(lib, 0)
        remove = shutil.rmtree

        def python310_remove(path, ignore_errors=False, onerror=None):
            return remove(path, ignore_errors=ignore_errors, onerror=onerror)

        with patch("time.time", return_value=7 * 24 * 3600), patch("shutil.rmtree", python310_remove):
            self.request(record["poster"], 404)
            self.assertEqual(self.request("/api/status")["clips"], [])
        self.assertFalse((lib.clips / record["id"]).exists())

    def synthetic_clip(self, lib, created):
        with patch("time.time", return_value=created):
            stage = lib.staging()
            for name in ("poster.jpg", "clean.mp4", "overlay.mp4"):
                (stage / name).write_bytes(f"{name}/{created}".encode())
            return lib.commit(stage, name="synthetic", source="file", start=0, end=4,
                              ownership="operator-only", marker=None, kind="clip", rows=[])

    def exercise_expiry(self, failure=None):
        self.boot("snapshot")
        lib = self.svc.lib
        week = 7 * 24 * 3600
        old, fresh = (self.synthetic_clip(lib, created) for created in (100, 102))
        expired_dir = lib.clips / old["id"]
        fresh_dir = lib.clips / fresh["id"]
        fresh_bytes = {p.name: p.read_bytes() for p in fresh_dir.iterdir()}
        unindexed = lib.clips / lib.staging().name
        unindexed.mkdir()
        sentinel = unindexed / "poster.jpg"
        sentinel.write_bytes(b"unindexed")
        assets = ("poster", "clean", "overlay", "trace")
        with patch("time.time", return_value=99 + week):
            self.assertEqual(self.request("/api/status")["clips"], [fresh, old])
            for key in assets:
                self.request(old[key])
        with patch("time.time", return_value=100 + week):
            for key in assets:
                self.request(old[key], 404)
                self.request(fresh[key])
            remove = lib._remove_clip

            def first_attempt(path):
                self.assertEqual(Path(path).name, old["id"])
                if failure is None:
                    return remove(path)
                if failure == "partial":
                    (expired_dir / "clip.json").unlink()
                raise PermissionError("synthetic offline storage")

            with patch.object(lib, "_remove_clip", side_effect=first_attempt) as attempt:
                self.assertEqual(self.request("/api/status")["clips"], [fresh])
                self.assertEqual(attempt.call_count, 1)
            if failure:
                self.assertEqual(len(list(expired_dir.iterdir())), 4 if failure == "partial" else 5)
                with patch("time.time", return_value=99 + week):
                    for key in assets:
                        self.request(old[key], 404)
            else:
                self.assertFalse(expired_dir.exists())
            self.assertEqual(self.request("/api/status")["clips"], [fresh])
            self.assertEqual(sentinel.read_bytes(), b"unindexed")
            self.assertEqual({p.name: p.read_bytes() for p in fresh_dir.iterdir()}, fresh_bytes)
            self.assertFalse(expired_dir.exists())

    def test_http_expiry_normal(self):
        self.exercise_expiry()

    def test_http_expiry_retries_failed_removal(self):
        self.exercise_expiry("offline")

    def test_http_expiry_retries_partial_removal(self):
        self.exercise_expiry("partial")

    def test_pending_expiry_respects_selected_root(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]
        with tempfile.TemporaryDirectory() as tmp:
            root, detached = Path(tmp) / "selected", Path(tmp) / "detached"
            library(root).close()
            with patch.object(sys, "platform", "linux"):
                lib = library(root, existing=True)
            try:
                cid = self.synthetic_clip(lib, 0)["id"]
                with patch.object(lib, "_remove_clip"):
                    self.assertEqual(lib.catalog(), [])
                root.rename(detached)
                with self.assertRaises(FileNotFoundError):
                    lib.prune()
                other = root / "clips" / cid
                other.mkdir(parents=True)
                sentinel = other / "poster.jpg"
                sentinel.write_bytes(b"other")
                with self.assertRaisesRegex(RuntimeError, "selected library"):
                    lib.prune()
                self.assertEqual(sentinel.read_bytes(), b"other")
                self.assertTrue((detached / "clips" / cid).is_dir())
            finally:
                lib.close()

    def test_pending_expiry_does_not_accept_a_reused_id(self):
        self.boot("snapshot")
        lib = self.svc.lib
        record = self.synthetic_clip(lib, 0)
        stage = lib.scratch / record["id"]
        with patch.object(lib, "_remove_clip"):
            self.assertEqual(lib.catalog(), [])
        (lib.clips / stage.name).rename(stage)
        with self.assertRaises(FileExistsError):
            lib.publish(stage.parent, [dict(record, created=1_000_000_000_000)])

    def test_expiry_cannot_follow_a_root_swap_during_removal(self):
        self.boot("snapshot")
        lib = self.svc.lib
        cid = self.synthetic_clip(lib, 0)["id"]
        walk = os.fwalk
        with tempfile.TemporaryDirectory(dir=lib.root.parent) as tmp:
            detached = Path(tmp) / "detached"
            other = Path(tmp) / "other"
            collision = other / "clips" / cid
            collision.mkdir(parents=True)
            (collision / "poster.jpg").write_bytes(b"other")

            def swap_then_remove(path, **kwargs):
                lib.root.rename(detached)
                other.rename(lib.root)
                return walk(path, **kwargs)

            try:
                with patch("os.fwalk", side_effect=swap_then_remove):
                    self.assertEqual(lib.catalog(), [])
                self.assertTrue((lib.clips / cid / "poster.jpg").is_file())
            finally:
                lib.root.rename(other)
                detached.rename(lib.root)

    def test_commit_and_rollback_use_owned_directories(self):
        self.boot("snapshot")
        lib = self.svc.lib
        first, second = lib.staging(), lib.staging()
        replace = os.replace
        moves = []

        def move(src, dst, **kw):
            if Path(src).name in (first.name, second.name):
                parent = kw.get("src_dir_fd")
                target = kw.get("dst_dir_fd")
                moves.append((os.fstat(parent).st_ino if parent is not None else None,
                              os.fstat(target).st_ino if target is not None else None))
                if Path(src).name == second.name:
                    raise OSError("injected second move")
            return replace(src, dst, **kw)

        with patch("os.replace", move), self.assertRaisesRegex(OSError, "second move"):
            lib.publish(first.parent, [{"id": first.name}, {"id": second.name}])
        work, clips = lib.scratch.stat().st_ino, lib.clips.stat().st_ino
        self.assertEqual(moves, [(work, clips), (work, clips), (clips, work)])
        self.assertTrue(first.is_dir())
        self.assertEqual(list(lib.pending.iterdir()), [])

    def test_http_status_finishes_before_close_releases_descriptors(self):
        self.boot("snapshot")
        lib = self.svc.lib
        self.synthetic_clip(lib, 0)
        entered, resume, closing, released = (Event() for _ in range(4))
        def remove(cid):
            entered.set()
            if not resume.wait(5):
                raise RuntimeError("deadline")
        real_close = lib.close
        def close():
            closing.set()
            if not entered.wait(5):
                raise RuntimeError("deadline")
            real_close()
            released.set()
        with patch.object(lib, "_remove_clip", remove), patch.object(lib, "close", close), ThreadPoolExecutor(2) as pool:
            done = pool.submit(self.svc.close)
            self.assertTrue(closing.wait(5))
            status = pool.submit(self.request, "/api/status")
            self.assertTrue(entered.wait(5))
            try:
                self.assertTrue(closing.wait(5))
                self.assertFalse(released.wait(.25))
            finally:
                resume.set()
            self.assertEqual(status.result(5)["clips"], [])
            done.result(5)
        self.assertEqual(self.request("/api/status")["clips"], [])

    def test_reopen_uses_owned_receipts_and_clips(self):
        self.boot("snapshot")
        lib = self.svc.lib
        cid = self.synthetic_clip(lib, 0)["id"]
        (lib.pending / cid).write_text(json.dumps([cid]))
        self.shutdown()
        rename, unlink = os.rename, os.unlink
        moves, receipts = [], []
        def move(src, dst, **kw):
            if Path(src).name == cid:
                moves.append((kw.get("src_dir_fd") is not None, kw.get("dst_dir_fd") is not None))
            return rename(src, dst, **kw)
        def remove(path, **kw):
            if Path(path).name == cid:
                receipts.append(kw.get("dir_fd") is not None)
            return unlink(path, **kw)
        with patch.object(sys, "platform", "linux"), patch("os.rename", move), patch("os.unlink", remove):
            opened = type(lib)(lib.root, existing=True)
            opened.close()
        self.assertEqual(moves, [(True, True)])
        self.assertEqual(receipts, [True])
        self.assertEqual(list(lib.clips.iterdir()), [])
        self.assertEqual(list(lib.pending.iterdir()), [])

    def test_reopen_checks_validated_identity_before_recovery(self):
        self.boot("snapshot")
        lib = self.svc.lib
        cid = self.synthetic_clip(lib, 0)["id"]
        receipt = lib.pending / cid
        receipt.write_text(json.dumps([cid]))
        self.shutdown()
        validated = lib.clips.stat()
        other = lib.scratch.stat()
        fstat = os.fstat

        def identity(fd):
            actual = fstat(fd)
            return other if os.path.samestat(actual, validated) else actual

        with patch.object(sys, "platform", "linux"):
            with patch("os.fstat", identity), patch.object(type(lib), "_load") as recover:
                with self.assertRaisesRegex(RuntimeError, "selected library"):
                    type(lib)(lib.root, existing=True).close()
                recover.assert_not_called()
            self.assertTrue((lib.clips / cid / "poster.jpg").is_file())
            self.assertEqual(json.loads(receipt.read_text()), [cid])
            type(lib)(lib.root, existing=True).close()
        self.assertFalse(receipt.exists())
        self.assertFalse((lib.clips / cid).exists())

    def test_commit_writes_metadata_in_verified_stage(self):
        self.boot("snapshot")
        lib = self.svc.lib
        stage = lib.staging()
        for name in ("clean.mp4", "overlay.mp4", "poster.jpg"):
            (stage / name).write_bytes(b"fixture")
        expected = stage.stat()
        opened = {}
        real_open = os.open
        def observe(name, flags, *args, **kwargs):
            if name in ("trace.json", "clip.json") and flags & os.O_WRONLY:
                fd = kwargs.get("dir_fd")
                opened[name] = fd is not None and os.path.samestat(os.fstat(fd), expected)
            return real_open(name, flags, *args, **kwargs)
        with patch("os.open", observe):
            lib.commit(stage, name="synthetic", source="file", start=0, end=4,
                       ownership="operator-only", marker=None, kind="clip", rows=[])
        self.assertEqual(opened, {"trace.json": True, "clip.json": True})

    def test_repaired_library_bytes(self):
        actual = hashlib.sha256(LIBRARY.read_bytes()).hexdigest() if LIBRARY.is_file() else None
        self.assertEqual(actual, LIBRARY_DIGEST)

    @unittest.skipUnless(all(find_spec(m) for m in ("numpy", "cv2", "av")), "requires the studio codecs")
    def test_overlay_writer_sets_up_its_stream_without_deprecated_attributes(self):
        import av
        import numpy
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "overlay.mp4"
        writer = runpy.run_path(str(LIBRARY))["DiagnosticVideo"](path)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            for i in range(12):
                writer.write(numpy.full((48, 64, 3), 20 + i*15, numpy.uint8), i / 10)
            writer.close()
        self.assertEqual([str(w.message) for w in caught if issubclass(w.category, DeprecationWarning)], [])
        with av.open(str(path)) as clip:
            frames = [(f.width, f.height, f.format.name, round(f.time * 1000)) for f in clip.decode(video=0)]
        self.assertEqual(frames, [(64, 48, "yuv420p", i * 100) for i in range(12)])
        # x264 records its settings in the stream: crf 21, and what only the ultrafast preset turns off.
        settings = path.read_bytes().partition(b"x264 - core")[2].partition(b"\0")[0].split()
        for setting in (b"crf=21.0", b"cabac=0", b"subme=0", b"bframes=0"):
            self.assertIn(setting, settings)

    def test_reopen_refuses_nonprivate_root_before_recovery(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]
        cases = [(0o777, os.geteuid(), False), (0o750, os.geteuid(), False), (0o700, os.geteuid() + 1, False)]
        if sys.platform == "darwin":
            cases.append((0o700, os.geteuid(), True))
        for mode, uid, acl in cases:
            with self.subTest(mode=oct(mode), uid=uid, acl=acl), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / "library"
                library(root).close()
                stage = root / ".work" / ("a" * 32)
                stage.mkdir()
                sentinel = stage / "sample"
                sentinel.write_bytes(b"synthetic")
                root.chmod(mode)
                if acl:
                    subprocess.run(["/bin/chmod", "+a", "everyone allow list,search", root], check=True)
                    before = subprocess.check_output(["/bin/ls", "-lde", root])
                with patch("os.geteuid", return_value=uid):
                    with self.assertRaisesRegex(ValueError, "owner-only"):
                        library(root, existing=True).close()
                self.assertEqual(root.stat().st_mode & 0o777, mode)
                if acl:
                    self.assertEqual(subprocess.check_output(["/bin/ls", "-lde", root]), before)
                self.assertEqual(sentinel.read_bytes(), b"synthetic")

    def test_reopen_requires_verified_volume_ownership_before_lock(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "library"
            library(root).close()
            stage = root / ".work" / ("a" * 32)
            stage.mkdir()
            sentinel = stage / "original"
            sentinel.write_bytes(b"synthetic original")
            disk = "disk7s2"
            for info in ({"GlobalPermissionsEnabled": False}, {}, {"GlobalPermissionsEnabled": "true"},
                         {"DeviceIdentifier": "disk0", "GlobalPermissionsEnabled": True},
                         plistlib.dumps([]), b"invalid plist", subprocess.CalledProcessError(1, "diskutil"), OSError("no tool")):
                with self.subTest(info=info):
                    result = (plistlib.dumps({"DeviceIdentifier": disk, **info})
                              if isinstance(info, dict) else info)
                    with patch.object(sys, "platform", "darwin"), patch("subprocess.run") as ls, \
                            patch("subprocess.check_output", side_effect=[disk.encode(), result]) as probe, \
                            patch("fcntl.flock") as lock:
                        ls.return_value = subprocess.CompletedProcess([], 0, stdout=b"owner-only")
                        with self.assertRaisesRegex(ValueError, "volume ownership"):
                            library(root, existing=True).close()
                        self.assertEqual([call.args[0] for call in probe.call_args_list],
                                         [['/usr/bin/stat', '-f', '%Sd', root],
                                          ['/usr/sbin/diskutil', 'info', '-plist', disk]])
                        lock.assert_not_called()
                    self.assertEqual(sentinel.read_bytes(), b"synthetic original")

    def test_reopen_stops_when_stat_cannot_identify_device(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]
        cases = {"empty": b"", "unknown": b"not-a-disk", "error": OSError("stat failed"),
                 "timeout": subprocess.TimeoutExpired("stat", 5)}
        for case, result in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / "library"
                library(root).close()
                stage = root / ".work" / ("a" * 32)
                stage.mkdir()
                original = stage / "original"
                original.write_bytes(b"synthetic original")
                with patch.object(sys, "platform", "darwin"), \
                        patch("subprocess.check_output", side_effect=[result, b"invalid plist"]) as probe, \
                        patch("fcntl.flock") as lock, patch.object(library, "_recover_pending") as recover:
                    with self.assertRaisesRegex(ValueError, "volume ownership"):
                        library(root, existing=True).close()
                    probe.assert_called_once_with(['/usr/bin/stat', '-f', '%Sd', root], timeout=5)
                    lock.assert_not_called()
                    recover.assert_not_called()
                self.assertEqual(original.read_bytes(), b"synthetic original")

    def test_replaced_root_refuses_new_staging_and_publication(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]

        def snapshot(root):
            return {p.relative_to(root): p.read_bytes() if p.is_file() else None
                    for p in root.rglob("*")}

        for operation in ("staging", "publish"):
            with self.subTest(operation=operation), tempfile.TemporaryDirectory() as tmp, \
                    patch.dict(os.environ, HOME=tmp):
                home = Path(tmp)
                selected, other = home / "selected", home / "other"
                library(selected).close()
                library(other).close()
                # Isolate the save path from the separately tested macOS volume probes.
                with patch.object(sys, "platform", "linux"):
                    opened = library(selected, existing=True)
                try:
                    stage = opened.staging()
                    record = {"id": stage.name, "created": 1}
                    (stage / "original").write_bytes(b"original")
                    replacement_stage = other / ".work" / stage.name
                    replacement_stage.mkdir()
                    (replacement_stage / "replacement").write_bytes(b"replacement")
                    selected.rename(home / "detached")
                    other.rename(selected)
                    before = snapshot(home)
                    with self.assertRaisesRegex(RuntimeError, "selected library"):
                        if operation == "staging":
                            opened.staging()
                        else:
                            opened.publish(stage.parent, [record])
                    self.assertEqual(snapshot(home), before)
                    self.assertEqual(opened.entries, {})
                finally:
                    opened.close()

    def test_selected_root_guards_reads_and_retention(self):
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library = runpy.run_path(str(LIBRARY))["Library"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "selected"
            library(root).close()
            with patch.object(sys, "platform", "linux"):
                opened = library(root, existing=True)
            try:
                now = 2_000_000
                cutoff = now - 7 * 24 * 3600
                expired, fresh = "a" * 32, "b" * 32
                records = {cid: {"id": cid, "created": created, "poster": "poster.jpg"}
                           for cid, created in ((expired, cutoff), (fresh, cutoff + 1))}
                for cid in records:
                    clip = opened.clips / cid
                    clip.mkdir()
                    (clip / "poster.jpg").write_bytes(b"synthetic")
                with patch("time.time", return_value=now), patch.object(opened, "_remove_clip") as remove:
                    for operation in ("catalog", "asset", "prune"):
                        for state, probe, error in (
                                ("changed", {"return_value": Path(tmp).stat()}, RuntimeError),
                                ("unavailable", {"side_effect": OSError("offline")}, OSError)):
                            with self.subTest(operation=operation, state=state):
                                remove.reset_mock()
                                opened.entries = records.copy()
                                with patch.object(Path, "lstat", **probe), self.assertRaises(error):
                                    if operation == "asset":
                                        opened.asset(fresh, "poster.jpg")
                                    else:
                                        getattr(opened, operation)()
                                remove.assert_not_called()
                                self.assertEqual(opened.entries, records)
                    remove.reset_mock()
                    opened.entries = records.copy()
                    self.assertIsNone(opened.asset(expired, "poster.jpg"))
                    self.assertEqual(opened.asset(fresh, "poster.jpg").read_bytes(), b"synthetic")
                    self.assertEqual(opened.catalog(), [records[fresh]])
                    remove.assert_called_once_with(expired)
            finally:
                opened.close()

    def test_commit_exposes_complete_clip_and_source_clock_trace(self):
        self.assertTrue(LIBRARY.is_file(), "clip library must exist to commit staged media")
        # This storage path needs neither the image codecs nor the camera.
        with patch.dict(sys.modules, {name: ModuleType(name) for name in ("cv2", "numpy")}):
            library_class = runpy.run_path(str(LIBRARY))["Library"]
        with tempfile.TemporaryDirectory() as root:
            library = library_class(root)
            try:
                staged = library.staging()
                for name in ("clean.mp4", "overlay.mp4", "poster.jpg"):
                    (staged / name).write_bytes(b"synthetic")
                self.assertEqual(library.catalog(), [])
                rows = [{"t": 0.0, "source_t": 12.0}]
                record = library.commit(staged, name="synthetic", source="file", start=12, end=16,
                                        ownership="operator-only", marker=None, kind="clip", rows=rows)
                self.assertFalse(staged.exists())
                self.assertEqual([entry["id"] for entry in library.catalog()], [staged.name])
                self.assertEqual(record["id"], staged.name)
                self.assertEqual(library.asset(staged.name, "clean.mp4").read_bytes(), b"synthetic")
                trace = json.loads(library.asset(staged.name, "trace.json").read_text())
                self.assertEqual(trace, {"start": 12, "end": 16, "rows": rows,
                                         "cuts": [], "clock": "source-seconds"})
            finally:
                library.close()
