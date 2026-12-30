"""Test overlay file output without opening media or launching an encoder."""
from importlib.util import find_spec
from io import BytesIO
from math import prod
from pathlib import Path
from subprocess import PIPE, TimeoutExpired
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from test_field_camera_input_verification import load_media


class FieldOverlayTests(unittest.TestCase):
    def setUp(self):
        self.media = load_media()
        if find_spec("numpy"):
            import numpy
            self.media.np = numpy
        else:
            # Mirror just the two array operations using real, strided buffer views.
            self.media.np.uint8 = "B"
            self.media.np.ascontiguousarray = lambda frame: memoryview(frame.view.tobytes())
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch("tempfile.tempdir", str(self.root)))
        self.dest = self.root / "overlay.mp4"
        self.dest.write_bytes(b"old")
        self.process = Mock(stdin=BytesIO())
        self.process.poll.return_value = 0
        self.process.wait.return_value = 0
        self.launch = self.enterContext(patch.object(self.media.subprocess, "Popen", side_effect=self.start))

    def public(self, name):
        target = getattr(self.media, name, None)
        self.assertTrue(callable(target), f"{name} must be callable")
        return target

    def start(self, args, *, stdin, stderr):
        self.assertEqual(stdin, PIPE)
        self.stage = Path(args[-1])
        self.assertEqual(self.stage.parent, self.dest.parent)
        self.assertRegex(self.stage.name, r"^\.overlay-[0-9a-f]{32}\.mp4$")
        self.assertFalse(self.stage.exists())
        self.stage.write_bytes(b"encoded")
        self.diagnostics = stderr
        self.addCleanup(stderr.close)
        return self.process

    def frame(self, shape=(2, 3, 3), fmt="B", stride=1):
        raw = bytes(range(prod(shape) * memoryview(b"").cast(fmt).itemsize))
        view = memoryview(raw).cast(fmt, shape)[::stride]
        if hasattr(self.media.np, "asarray"):
            return self.media.np.asarray(view)
        return SimpleNamespace(view=view, shape=view.shape, ndim=view.ndim, dtype=view.format)

    def test_open_file_delegates_without_opening_file(self):
        with patch.object(self.media, "FileSource") as source:
            self.assertIs(self.public("open_file")(self.dest), source.return_value)
            source.assert_called_once_with(self.dest)
        self.launch.assert_not_called()

    def test_open_camera_delegates_defaults_and_overrides(self):
        with patch.object(self.media, "CameraSource") as source:
            factory = self.public("open_camera")
            self.assertIs(factory("1"), source.return_value)
            source.assert_called_once_with("1", 0, True, Path.home() / "Movies/ChalkCut/spool", None)
            size = (640, 480)
            self.assertIs(factory("2", rotation=90, require4k=False, spool=self.root, native_size=size),
                          source.return_value)
            source.assert_called_with("2", 90, False, self.root, size)
        self.launch.assert_not_called()

    def test_fps_must_be_positive_and_finite(self):
        writer = self.public("OverlayWriter")
        for fps in (0, -1, float("nan"), float("inf"), -float("inf")):
            with self.subTest(fps=fps), self.assertRaisesRegex(self.media.MediaError, "positive and finite"):
                writer(self.dest, fps)
        self.launch.assert_not_called()

    def test_close_before_write_is_final_and_leaves_no_files(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.close()
        writer.close()
        with self.assertRaisesRegex(self.media.MediaError, "closed"):
            writer.write(self.frame())
        self.launch.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.dest])
        self.assertEqual(self.dest.read_bytes(), b"old")

    def test_invalid_first_frames_never_start_encoder(self):
        writer = self.public("OverlayWriter")(self.dest)
        for shape, fmt in (((2, 3, 3), "H"), ((2, 3), "B"), ((1, 2, 3, 3), "B"), ((2, 3, 4), "B")):
            with self.subTest(shape=shape, fmt=fmt), self.assertRaisesRegex(self.media.MediaError, "uint8 BGR"):
                writer.write(self.frame(shape, fmt))
        self.launch.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.dest])

    def test_strided_bgr_frames_use_silent_padded_faststart_output(self):
        self.dest = self.root / "new" / "overlay.mp4"
        writer = self.public("OverlayWriter")(self.dest, fps=12.5)
        self.assertFalse(self.dest.parent.exists())
        self.launch.assert_not_called()
        writer.write(self.frame((6, 5, 3), stride=2))
        args = self.launch.call_args.args[0]
        self.assertEqual(args[:-1], [
            "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
            "-s", "5x3", "-r", "12.5", "-i", "pipe:0", "-an", "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        ])
        writer.write(self.frame((3, 5, 3)))
        self.launch.assert_called_once()
        expected = bytes([*range(15), *range(30, 45), *range(60, 75), *range(45)])
        self.assertEqual(self.process.stdin.getvalue(), expected)
        self.assertFalse(self.dest.exists())
        writer.close()
        self.assertEqual(self.dest.read_bytes(), b"encoded")

    def test_dimension_changes_do_not_write_more_bytes(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.write(self.frame())
        before = self.process.stdin.getvalue()
        for shape in ((3, 3, 3), (2, 4, 3)):
            with self.subTest(shape=shape), self.assertRaisesRegex(self.media.MediaError, "dimensions changed"):
                writer.write(self.frame(shape))
        self.assertEqual(self.process.stdin.getvalue(), before)
        writer.close()

    def test_close_waits_for_success_before_replacing_once(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.write(self.frame())

        def finish(timeout):
            self.assertTrue(self.process.stdin.closed)
            self.assertEqual(self.dest.read_bytes(), b"old")
            self.assertTrue(self.stage.is_file())
            return 0

        self.process.wait.side_effect = finish
        writer.close()
        self.assertEqual(self.dest.read_bytes(), b"encoded")
        self.assertFalse(self.stage.exists())
        self.assertTrue(self.diagnostics.closed)
        writer.close()
        self.process.wait.assert_called_once_with(timeout=60)
        self.process.kill.assert_not_called()
        with self.assertRaisesRegex(self.media.MediaError, "closed"):
            writer.write(self.frame())

    def test_broken_pipe_is_reported_at_write(self):
        writer = self.public("OverlayWriter")(self.dest)
        self.process.stdin = Mock()
        self.process.stdin.write.side_effect = BrokenPipeError()
        with self.assertRaisesRegex(self.media.MediaError, "encoder stopped") as raised:
            writer.write(self.frame())
        self.assertIsInstance(raised.exception.__cause__, BrokenPipeError)
        self.assertEqual(self.dest.read_bytes(), b"old")
        self.process.wait.return_value = 1
        with self.assertRaises(self.media.MediaError):
            writer.close()

    def assert_failed_output_cleaned(self):
        self.assertEqual(self.dest.read_bytes(), b"old")
        self.assertFalse(self.stage.exists())
        self.assertTrue(self.diagnostics.closed)

    def test_nonzero_exit_reports_only_replacement_decoded_tail(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.write(self.frame())
        self.process.wait.return_value = self.process.poll.return_value = 7
        self.diagnostics.write(b"omit" + b"x" * 1998 + "끝".encode() + b"\xff")
        with self.assertRaises(self.media.MediaError) as raised:
            writer.close()
        self.assertEqual(str(raised.exception), "Overlay export failed: " + "x" * 1998 + "끝\ufffd")
        self.assert_failed_output_cleaned()
        self.process.kill.assert_not_called()

    def test_timeout_kills_and_reaps_running_encoder(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.write(self.frame())
        self.process.wait.side_effect = [TimeoutExpired("encoder", 60), -9]
        self.process.poll.return_value = None
        with self.assertRaises(TimeoutExpired):
            writer.close()
        self.assertEqual(self.process.method_calls, [call.wait(timeout=60), call.poll(), call.kill(), call.wait()])
        self.assert_failed_output_cleaned()
        writer.close()
        self.assertEqual(self.process.wait.call_count, 2)

    def test_replace_exception_cleans_up_without_killing_finished_encoder(self):
        writer = self.public("OverlayWriter")(self.dest)
        writer.write(self.frame())
        with patch.object(Path, "replace", side_effect=OSError("replace failed")):
            with self.assertRaisesRegex(OSError, "replace failed"):
                writer.close()
        self.assert_failed_output_cleaned()
        self.process.kill.assert_not_called()
