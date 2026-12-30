from pathlib import Path
from subprocess import PIPE, TimeoutExpired
from tempfile import TemporaryDirectory
from threading import Lock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from test_field_media_ring import INIT, fragment, load_media


class FieldCameraExportTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()
        # Construct only the exporter: no device, capture process or model.
        self.camera = object.__new__(self.media.CameraSource)
        self.camera._export_lock = Lock()
        self.camera._ring = self.ring = self.media._MemoryRing()
        self.camera._closed, self.camera.error = False, None
        self.camera._process = Mock()
        self.camera._process.poll.return_value = None
        self.camera.min_free_bytes = 2 * 1024**3
        self.dest = Path(self.enterContext(TemporaryDirectory())) / "clip.mp4"
        self.ring.init = INIT
        for second in (4, 5, 6, 7):
            self.ring.append(second, second + 1, fragment(second))
        self.now = 20
        self.clock = Mock(monotonic=lambda: self.now)
        self.clock.sleep.side_effect = self.advance
        self.media.time = self.clock
        self.space = SimpleNamespace(free=self.camera.min_free_bytes)
        self.disk_usage = self.enterContext(patch.object(self.media.shutil, "disk_usage", return_value=self.space))
        self.popen = self.enterContext(patch.object(self.media.subprocess, "Popen", side_effect=self.encode))
        self.probe = self.media.probe = Mock(return_value={"duration": 1.5})
        self.process = Mock(returncode=0, stdout=None, stderr=None)
        self.process.communicate.return_value = (None, b"encoder diagnostic")
        self.pipe = Mock()

    def advance(self, seconds):
        self.assertGreater(seconds, 0)
        self.now = round(self.now + seconds, 6)
        self.assertLessEqual(self.now, 32, "snapshot polling exceeded its deadline")

    def encode(self, args, **kwargs):
        self.stage = Path(args[-1])
        self.assertEqual(self.stage.parent, self.dest.parent)
        self.assertNotEqual(self.stage, self.dest)
        self.stage.write_bytes(b"encoded output")
        self.process.stdin = self.pipe
        return self.process

    def export(self, start=5.25, end=6.75):
        method = getattr(self.camera, "export_clean", None)
        self.assertTrue(callable(method), "camera cannot export a clean clip from its RAM ring")
        return method(start, end, self.dest)

    def test_busy_export_refuses_without_waiting_or_delegating(self):
        lock = self.camera._export_lock = Mock()
        lock.acquire.return_value = False
        delegate = self.camera._export_clean = Mock()
        with self.assertRaisesRegex(self.media.MediaError, "Another clean export"):
            self.export()
        lock.acquire.assert_called_once_with(blocking=False)
        delegate.assert_not_called()
        lock.release.assert_not_called()

    def test_delegate_holds_lock_and_failure_releases_it_for_retry(self):
        def fail(*args):
            self.assertTrue(self.camera._export_lock.locked())
            raise self.media.MediaError("failed delegate")

        delegate = self.camera._export_clean = Mock(side_effect=fail)
        with self.assertRaisesRegex(self.media.MediaError, "failed delegate"):
            self.export()
        delegate.assert_called_once_with(5.25, 6.75, self.dest)
        self.assertFalse(self.camera._export_lock.locked())
        delegate.side_effect = None
        self.export()
        self.assertFalse(self.camera._export_lock.locked())

    def test_invalid_intervals_do_not_read_ring_or_touch_disk(self):
        self.ring.snapshot = Mock()
        for start, end in [(-1, 1), (1, 1), (2, 1), (float("nan"), 2), (1, float("inf"))]:
            with self.subTest(start=start, end=end), self.assertRaisesRegex(self.media.MediaError, "Clip interval"):
                self.export(start, end)
        self.ring.snapshot.assert_not_called()
        self.disk_usage.assert_not_called()
        self.popen.assert_not_called()
        self.assertEqual(list(self.dest.parent.iterdir()), [])

    def test_wait_for_gops_then_pipe_only_selected_fragments_and_replace_after_probe(self):
        self.ring.clear()
        self.ring.init = INIT
        self.ring.append(4, 5, fragment(4))
        self.ring.append(5, 6, fragment(5))
        self.dest.write_bytes(b"previous")

        def finish_gop(seconds):
            self.advance(seconds)
            self.popen.assert_not_called()
            self.ring.append(6, 7, fragment(6))
            self.ring.append(7, 8, fragment(7))

        def validate(path):
            self.assertEqual(path, self.stage)
            self.assertEqual(self.dest.read_bytes(), b"previous")
            self.assertCountEqual(self.dest.parent.iterdir(), [self.dest, self.stage])
            self.assertEqual(path.read_bytes(), b"encoded output")
            self.staged_inode = path.stat().st_ino
            return {"duration": 1.5}

        self.clock.sleep.side_effect = finish_gop
        self.probe.side_effect = validate
        self.export()
        self.clock.sleep.assert_called_once_with(.05)
        self.popen.assert_called_once()
        args, = self.popen.call_args.args
        self.assertEqual(args[0], "ffmpeg")
        self.assertEqual([args[i+1] for i, flag in enumerate(args) if flag == "-i"], ["pipe:0"])
        for flag, value in [("-ss", "0.25"), ("-t", "1.5"), ("-map", "0:v:0")]:
            self.assertEqual(args[args.index(flag)+1], value)
        self.assertIn("-an", args)
        self.assertEqual(self.popen.call_args.kwargs["stdin"], PIPE)
        self.assertEqual(self.pipe.method_calls, [call.write(INIT), call.write(fragment(5)),
                                                  call.write(fragment(6)), call.close()])
        self.probe.assert_called_once_with(self.stage)
        self.assertEqual(self.dest.stat().st_ino, self.staged_inode)
        self.assertEqual(self.dest.read_bytes(), b"encoded output")
        self.assertEqual(list(self.dest.parent.iterdir()), [self.dest])

    def test_missing_snapshot_stops_on_close_error_or_capture_exit(self):
        self.ring.clear()
        for closed, error, code in [(True, None, None), (False, "lost", None), (False, None, 0)]:
            with self.subTest(closed=closed, error=error, code=code):
                self.camera._closed, self.camera.error = closed, error
                self.camera._process.poll.return_value = code
                with self.assertRaisesRegex(self.media.MediaError, "has not finalized"):
                    self.export()
                self.clock.sleep.assert_not_called()
                self.popen.assert_not_called()
                self.assertFalse(self.dest.exists())

    def test_missing_snapshot_expires_without_launching_encoder(self):
        self.ring.clear()
        with self.assertRaisesRegex(self.media.MediaError, "has not finalized"):
            self.export()
        self.assertEqual(self.now, 32)
        self.popen.assert_not_called()
        self.assertFalse(self.dest.exists())

    def test_low_disk_space_refuses_before_encoder_launch(self):
        self.space.free -= 1
        with self.assertRaisesRegex(self.media.MediaError, "free disk space"):
            self.export()
        self.disk_usage.assert_called_once_with(self.dest.parent)
        self.popen.assert_not_called()
        self.assertEqual(list(self.dest.parent.iterdir()), [])

    def test_handled_failures_remove_stage_without_publishing(self):
        for fault, message in [("encoder", "encoder diagnostic"), ("pipe", "clip export failed"),
                               ("timeout", "timed out"), ("probe", "invalid metadata"),
                               ("empty", "empty clip"), ("replace", "disk detached")]:
            with self.subTest(fault=fault):
                self.process.returncode = int(fault == "encoder")
                self.pipe.write.side_effect = BrokenPipeError("broken pipe") if fault == "pipe" else None
                self.process.communicate.side_effect = TimeoutExpired("fake", 120) if fault == "timeout" else None
                self.probe.side_effect = self.media.MediaError("invalid metadata") if fault == "probe" else None
                self.probe.return_value = {"duration": 0 if fault == "empty" else 1.5}
                with patch.object(Path, "replace", side_effect=OSError("disk detached")) as replace:
                    with self.assertRaisesRegex(self.media.MediaError, message):
                        self.export()
                    if fault == "replace":
                        replace.assert_called_once_with(self.dest)
                    else:
                        replace.assert_not_called()
                self.assertFalse(self.stage.exists())
                self.assertEqual(list(self.dest.parent.iterdir()), [])
                self.assertFalse(self.camera._export_lock.locked())
