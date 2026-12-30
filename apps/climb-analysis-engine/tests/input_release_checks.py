"""Synthetic input admission: a private checkout, embedded graphs and fake sessions."""
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from importlib import import_module
from importlib.util import find_spec
from io import StringIO
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import mkdtemp
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch


@unittest.skipUnless(find_spec("onnx"), "requires the optional ONNX parser")
class InputReleaseChecks(unittest.TestCase):
    def setUp(self):
        import test_field_detector_input as models
        fixture = self.models = models.LocalModelTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.pinned_input()
        self.legacy_engine = models.engine.Engine
        self.session = self.legacy_engine().session_sha256
        self.repo = fixture.root / "repo"
        self.src = self.repo / "apps/climb-analysis-engine/studio"
        self.src.mkdir(parents=True)
        for path in Path(models.engine.__file__).parent.glob("*.py"):
            shutil.copyfile(path, self.src / path.name)
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic approval")
        self.commit = self.git("rev-parse", "HEAD")
        self.path = self.src / "engine.py"
        self.good = self.path.read_bytes()
        self.changed = self.good.replace(b"landing - self.takeoff >= 3.", b"landing - self.takeoff >= 4.")
        self.assertEqual(sum(a != b for a, b in zip(self.good, self.changed)), 1)
        # Start a separate package from the fixture checkout, not this test runner's engine.
        self.enterContext(patch.dict(sys.modules))
        for name in list(sys.modules):
            if name == "studio" or name.startswith("studio."):
                del sys.modules[name]
        self.enterContext(patch.object(sys, "path", [str(self.src.parent), *sys.path]))
        self.verifier = import_module("studio.input_release")
        self.service = import_module("studio.service")
        self.enterContext(patch.object(self.service.shutil, "disk_usage", return_value=SimpleNamespace(free=8*1024**3)))
        self.camera = Mock(side_effect=AssertionError("camera opened"))
        self.file = Mock()
        self.lib = Mock(root=fixture.root)
        self.lib.scratch = fixture.root / "scratch"
        self.lib.scratch.mkdir()
        # This admission fixture models registration only; real handle ownership is tested separately.
        import_stages = set()

        def staging(parent=None, *, import_cleanup=False):
            stage = Path(mkdtemp(dir=parent or self.lib.scratch))
            if import_cleanup:
                import_stages.add(stage)
            return stage

        def discard_import_stage(stage):
            if stage in import_stages:
                import_stages.remove(stage)
                shutil.rmtree(stage)

        self.lib.staging.side_effect = staging
        self.lib.discard_import_stage.side_effect = discard_import_stage
        self.file.return_value = MagicMock(duration=1)
        self.file.return_value.stamped_frames.side_effect = AssertionError("first frame requested")
        self.enterContext(patch.object(self.service, "DiagnosticVideo"))
        self.studio = self.service.Studio(self.lib, camera_factory=self.camera, file_factory=self.file)
        self.addCleanup(self.studio.close)

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "user.name=Fixture", "-c",
                                       "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
                                       *args], cwd=self.repo, text=True).strip()

    def approve(self, commit=None, session=None):
        os.environ["CHALKCUT_INPUT_RELEASE"] = f"{commit or self.commit}:{session or self.session}"

    @staticmethod
    def cut(field):
        for n in range(35):
            feet = "UP" if n < 30 else "DOWN"
            row = field.decision.step(n / 10, feet, feet, reliable_bilateral=True)
            if row["cut"]:
                return row["cut"]

    def test_one_byte_changes_decision_but_not_session_pin(self):
        os.environ["CHALKCUT_SESSION_SHA256"] = self.session
        self.path.write_bytes(self.changed)
        ns = {"__name__": "studio.counterexample", "__package__": "studio"}
        exec(compile(self.changed, str(self.path), "exec"), ns)
        wrong = ns["Engine"]()
        self.assertEqual(wrong.session_sha256, self.session)
        self.assertIsNone(self.cut(wrong))
        self.assertIsNotNone(self.cut(self.legacy_engine()))
        self.approve()
        with self.assertRaisesRegex(RuntimeError, "engine.py"):
            self.verifier.select_input().create()

    def test_factory_runs_captured_bytes_and_freezes_each_input(self):
        self.approve()
        real_read = self.verifier.read_file
        def replace_after_read(root, name):
            data = real_read(root, name)
            if name == "engine.py":
                self.path.write_bytes(self.changed)
            return data
        with patch.object(self.verifier, "read_file", replace_after_read):
            first = self.verifier.select_input().create()
        manifest = getattr(first, "input_manifest", None)
        self.assertIsInstance(manifest, bytes, "No immutable input manifest")
        self.assertEqual(json.loads(manifest), {
            "schema": "chalkcut.field-input.v1", "commit": self.commit, "session_sha256": self.session,
            "sources": {"engine.py": sha256(self.good).hexdigest(),
                        "stickers.py": sha256((self.src / "stickers.py").read_bytes()).hexdigest()}})
        self.assertEqual(first.input_sha256, sha256(manifest).hexdigest())
        with self.assertRaises(AttributeError):
            first.input_manifest = b"other"
        with self.assertRaisesRegex(RuntimeError, "engine.py"):
            self.verifier.select_input().create()
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic four seconds")
        self.approve(commit=self.git("rev-parse", "HEAD"))
        second = self.verifier.select_input().create()
        self.assertNotEqual(second.input_sha256, first.input_sha256)
        self.assertIsNot(first.pose.session, second.pose.session)
        self.assertIsNotNone(self.cut(first))
        self.assertIsNone(self.cut(second))
        self.assertEqual(first.input_manifest, manifest)

    def lab_verify(self, pin):
        from engine_lab.workbench import main
        out, err = StringIO(), StringIO()
        with patch.object(sys, "argv", ["workbench", "verify-input", pin]), \
                redirect_stdout(out), redirect_stderr(err):
            try:
                main()
            except SystemExit as exc:
                return exc.code, out.getvalue(), err.getvalue()
        return 0, out.getvalue(), err.getvalue()

    def test_lab_identifies_field_input_without_changing_open_session(self):
        self.approve()
        first = self.service.select_input().create()
        original = first.input_sha256
        self.assertEqual(self.lab_verify(os.environ["CHALKCUT_INPUT_RELEASE"]), (0, original + "\n", ""))

        self.path.write_bytes(self.changed)
        self.git("add", "apps/climb-analysis-engine/studio/engine.py")
        self.git("commit", "-qm", "synthetic rule change")
        new = self.git("rev-parse", "HEAD") + ":" + self.session
        # Lab's explicit pin must not replace or read the Field operator's old selection.
        code, digest, error = self.lab_verify(new)
        self.assertEqual((code, error), (0, ""))
        self.assertEqual(first.input_sha256, original)
        self.assertIsNotNone(self.cut(first))
        self.assertNotEqual(digest.strip(), original)
        with patch.dict(os.environ, CHALKCUT_INPUT_RELEASE=new):
            second = self.service.select_input().create()
        self.assertEqual(digest, second.input_sha256 + "\n")
        self.assertIsNone(self.cut(second))

    def test_lab_rejects_changed_source_or_session_without_emitting_id(self):
        self.approve()
        pin = os.environ["CHALKCUT_INPUT_RELEASE"]
        for explicit, reason in [(self.commit + ":" + "0"*64, "session"), (pin, "engine.py")]:
            with self.subTest(reason=reason):
                if reason == "engine.py":
                    self.path.write_bytes(self.changed)
                code, output, error = self.lab_verify(explicit)
                self.assertIn(reason, error)
                self.assertEqual((code, output), (2, ""))

    def swapped_approvals(self):
        # A foreign Git directory still points at the approved ancestor with identical files.
        foreign = self.models.root / "foreign.git"
        shutil.copytree(self.repo / ".git", foreign)
        self.git("commit", "-q", "--allow-empty", "-m", "same sources in a different commit")
        head = self.git("rev-parse", "HEAD")
        self.enterContext(patch.dict(os.environ, GIT_DIR=str(foreign), GIT_WORK_TREE=str(self.repo)))
        return [(self.commit, self.session, "commit"), (head, "0"*64, "session")]

    def test_factory_refuses_commit_and_session_swaps(self):
        for commit, session, error in self.swapped_approvals():
            with self.subTest(reason=error):
                self.approve(commit, session)
                with self.assertRaisesRegex(RuntimeError, error):
                    self.verifier.select_input().create()

    def test_both_input_paths_refuse_swaps_before_first_frame(self):
        for commit, session, error in self.swapped_approvals():
            with self.subTest(reason=error):
                self.approve(commit, session)
                self.assert_rejected_before_frames(error)

    def assert_rejected_before_frames(self, reason):
        with self.subTest(lane="Live"):
            try:
                self.studio.start_live("synthetic", 0, False, [])
            except RuntimeError as exc:
                detail = str(exc)
            else:
                self.studio._live_thread.join(5)
                detail = self.studio.live["detail"]
            self.camera.assert_not_called()
            self.assertIn(reason, detail)
        with self.subTest(lane="Import"):
            self.assert_upload_rejected(reason)

    def assert_upload_rejected(self, reason):
        before = set(self.lib.scratch.iterdir())
        jid, path, stream = self.studio.begin_upload("synthetic.avi")
        with stream:
            stream.write(b"must not be probed")
        self.studio.submit_import(jid, path)
        deadline = monotonic() + 5
        while path.parent.exists() and monotonic() < deadline:
            sleep(.01)
        job = next(j for j in self.studio.snapshot()["imports"] if j["id"] == jid)
        self.assertEqual(job["status"], "error", job)
        self.assertIn(reason, job["detail"])
        self.assertEqual(set(self.lib.scratch.iterdir()), before)
        self.file.return_value.stamped_frames.assert_not_called()
        self.file.assert_not_called()  # Opening a FileSource can decode a frame during ffprobe.
        self.lib.publish.assert_not_called()

    def test_both_input_paths_refuse_changed_source_before_first_frame(self):
        self.approve()
        self.path.write_bytes(self.changed)
        self.assert_rejected_before_frames("engine.py")

    def test_both_input_paths_require_pinned_model_bytes_before_first_frame(self):
        self.approve()
        with patch.dict(os.environ, CHALKCUT_POSE_SHA256="0"*64):
            self.assert_rejected_before_frames("CHALKCUT_POSE_SHA256")
        for key in self.models.pin():
            del os.environ[key]
        self.assert_rejected_before_frames("model hashes")

    def test_pinned_input_refuses_changed_sticker_helper_and_incomplete_approval(self):
        self.approve()
        (self.src / "stickers.py").write_bytes(b"raise AssertionError('unexpected execution')")
        with self.assertRaisesRegex(RuntimeError, "stickers.py"):
            self.verifier.select_input().create()
        for bad in ("", self.commit, "HEAD:" + self.session):
            with self.subTest(bad=bad), patch.dict(os.environ, CHALKCUT_INPUT_RELEASE=bad):
                with self.assertRaisesRegex(RuntimeError, "CHALKCUT_INPUT_RELEASE"):
                    self.verifier.select_input().create()

    def test_rejected_import_preserves_running_live_input(self):
        # A reviewed synthetic step exposes which engine receives each sample.
        with self.path.open("ab") as out:
            out.write(b"\nclass Engine(Engine):\n    def step(self, pixels, t):\n        return pixels(self, t)\n")
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic sample observer")
        self.commit = self.git("rev-parse", "HEAD")
        opened, resume = Event(), Event()
        seen = {"live": [], "import": []}

        def pixels(lane):
            def observe(field, t):
                seen[lane].append((field, field.input_manifest))
                return None, field.decision.step(t, "UP", "UP")
            return observe

        def frames(stop):
            yield 0., pixels("live")
            opened.set()
            if not resume.wait(10):
                raise RuntimeError("test timed out")
            yield .1, pixels("live")
            stop.set()

        # Keep a bypassed (unverified) engine observable too, so rejection fails at admission.
        self.enterContext(patch.object(import_module("studio.engine").Engine, "step",
                                       lambda field, image, t: image(field, t)))
        source = self.set_frames(frames, pixels("import"))
        self.approve()
        self.studio.start_live("synthetic", 0, False, [])
        try:
            self.assertTrue(opened.wait(5), self.studio.live["detail"])
            snapshot = self.studio.snapshot()["live"]
            preview = self.studio.preview_packet()
            self.assertEqual(preview[0], b"preview")
            self.assertEqual(snapshot["status"], "running")
            path = self.models.root / "synthetic.mp4"
            good = self.studio.reserve_import(path.name)
            self.studio._process_file(good, path)
            self.assertEqual(self.studio._jobs[good]["status"], "done")
            source.stamped_frames.assert_called_once()
            self.lib.publish.assert_called_once()
            self.file.reset_mock()
            self.lib.publish.reset_mock()
            for reason in ("commit", "session", "CHALKCUT_POSE_SHA256", "engine.py"):
                with self.subTest(reason=reason), patch.dict(os.environ):
                    self.approve(commit="0"*40 if reason == "commit" else None,
                                 session="0"*64 if reason == "session" else None)
                    if reason == "CHALKCUT_POSE_SHA256":
                        os.environ[reason] = "0"*64
                    if reason == "engine.py":
                        self.path.write_bytes(self.path.read_bytes() + b"\n")
                    self.assert_upload_rejected(reason)
                    self.assertEqual(self.studio.live, snapshot)
                    self.assertEqual(self.studio.preview_packet(), preview)
        finally:
            resume.set()
            self.studio._live_thread.join(5)
        self.assertEqual(self.studio.live["status"], "stopped")
        first, second = seen["live"]
        imported, = seen["import"]
        self.assertEqual(first, second)
        self.assertIsInstance(first[1], bytes)
        self.assertEqual(json.loads(first[1])["commit"], self.commit)
        self.assertEqual(first[1], imported[1])
        self.assertIsNot(first[0], imported[0])

    def set_frames(self, frames, file_pixels):
        self.service.DiagnosticVideo.side_effect = lambda path: path.touch() or Mock()
        self.enterContext(patch.object(self.service, "encode_preview", return_value=(None, b"preview")))
        self.camera.side_effect = None
        self.camera.return_value = SimpleNamespace(width=32, height=32, fps=10, frames=frames, close=lambda: None)
        source = self.file.return_value
        source.stamped_frames.side_effect = None
        stamp = SimpleNamespace(capture_us=0, epoch=0, reason=None)
        source.stamped_frames.return_value = [SimpleNamespace(stamp=stamp, playback_t=0., bgr=file_pixels,
                                                             source_index=0)]
        return source

    def test_unpinned_services_process_frames_without_git(self):
        for key in self.models.pin():
            del os.environ[key]
        seen = []
        def observe(engine, pixels, t):
            seen.append((pixels, engine.input_manifest, engine.session_manifest))
            return None, engine.decision.step(t, "UP", "UP")
        def frames(stop):
            yield 0., "live"
            stop.set()
        self.enterContext(patch.object(import_module("studio.engine").Engine, "step", observe))
        self.enterContext(patch("subprocess.run", side_effect=AssertionError("unexpected Git lookup")))
        self.set_frames(frames, "file")
        self.studio.start_live("synthetic", 0, False, [])
        self.studio._live_thread.join(5)
        self.assertEqual(self.studio.live["status"], "stopped", self.studio.live["detail"])
        path = self.models.root / "synthetic.mp4"
        job = self.studio.reserve_import(path.name)
        self.studio._process_file(job, path)
        self.assertEqual(self.studio._jobs[job]["status"], "done")
        self.assertEqual(seen, [("live", None, None), ("file", None, None)])

    def test_missing_model_pins_denied_before_session_construction(self):
        self.approve()
        for key in self.models.pin():
            del os.environ[key]
        self.models.ort.InferenceSession.reset_mock()
        with self.assertRaisesRegex(RuntimeError, "model hashes"):
            self.verifier.select_input().create()
        self.models.ort.InferenceSession.assert_not_called()

    def test_unpinned_mode_needs_neither_git_nor_release_manifest(self):
        for key in self.models.pin():
            del os.environ[key]
        with patch("subprocess.run", side_effect=AssertionError("unexpected git lookup")):
            field = self.verifier.select_input().create()
        self.assertIsNone(getattr(field, "input_manifest", "missing"))
        self.assertIsNone(field.session_manifest)
