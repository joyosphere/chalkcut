from importlib import import_module
from importlib.util import find_spec, module_from_spec, spec_from_file_location
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
from types import ModuleType
import unittest
from unittest.mock import Mock, patch


MEDIA = Path(__file__).resolve().parents[1] / "studio" / "media.py"
METADATA = {"width": 32, "height": 16, "fps": 30, "duration": 2}


class FieldMediaFileTests(unittest.TestCase):
    def load_media(self, *, pixels=False):
        self.assertTrue(MEDIA.is_file(), "Field Studio local file I/O has not been restored")
        spec = spec_from_file_location("studio.media", MEDIA)
        module = module_from_spec(spec)
        # Portable tests never perform pixel operations.
        numpy = import_module("numpy") if pixels else ModuleType("numpy")
        with patch.dict(sys.modules, {spec.name: module, "numpy": numpy}):
            spec.loader.exec_module(module)
        return module

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.input = self.root / "input.mp4"
        self.input.touch()

    def probe_result(self, *, rotation=None, duration=2):
        stream = {"width": 32, "height": 16, "avg_frame_rate": "30/1"}
        if rotation is not None:
            stream["side_data_list"] = [{"rotation": rotation}]
        return json.dumps({"streams": [stream], "format": {"duration": str(duration)}})

    def test_rotation_controls_display_geometry(self):
        media = self.load_media()
        for rotation, size in [(-90, (16, 32)), (90, (16, 32)), (180, (32, 16)), (None, (32, 16))]:
            with self.subTest(rotation=rotation), patch.object(
                media.subprocess, "run", return_value=subprocess.CompletedProcess(
                    [], 0, stdout=self.probe_result(rotation=rotation)
                )
            ):
                source = media.FileSource(self.input)
                self.assertEqual((source.width, source.height), size)
                self.assertEqual((source.analysis_width, source.analysis_height), size)

    def test_missing_file_and_directory_are_rejected_before_probing(self):
        media = self.load_media()
        with patch.object(media, "probe", return_value=METADATA) as probe:
            for path in (self.root / "missing.mp4", self.root):
                with self.subTest(path=path), self.assertRaisesRegex(media.MediaError, "Video file not found"):
                    media.FileSource(path)
            probe.assert_not_called()

    def test_stopped_or_closed_source_does_not_start_decoder(self):
        media = self.load_media()
        with patch.object(media, "probe", return_value=METADATA), patch.object(
            media.subprocess, "Popen"
        ) as decode:
            source = media.FileSource(self.input)
            stop = Event()
            stop.set()
            self.assertEqual(list(source.frames(stop)), [])
            source.close()
            self.assertEqual(list(source.frames(Event())), [])
            decode.assert_not_called()

    def test_truncated_frame_raises_and_decoder_is_closed(self):
        media = self.load_media()
        process = Mock(stdout=BytesIO(bytes(32 * 16 * 3 - 1)), stderr=None, stdin=None)
        process.poll.return_value = None
        with patch.object(media, "probe", return_value=METADATA), patch.object(
            media.subprocess, "Popen", return_value=process
        ):
            source = media.FileSource(self.input)
            with self.assertRaisesRegex(media.MediaError, "Incomplete decoded frame"):
                list(source.frames(Event()))
        self.assertTrue(process.stdout.closed)
        process.terminate.assert_called_once()
        process.wait.assert_called_once()

    def test_decoder_failure_is_not_normal_eof(self):
        media = self.load_media()
        process = Mock(stdout=BytesIO(), stderr=None, stdin=None)
        process.poll.return_value = process.wait.return_value = 1
        with patch.object(media, "probe", return_value=METADATA), patch.object(
            media.subprocess, "Popen", return_value=process
        ) as popen:
            with self.assertRaisesRegex(media.MediaError, "decoder failed"):
                list(media.FileSource(self.input).frames(Event()))
            self.assertIn("-xerror", popen.call_args.args[0])
        self.assertTrue(process.stdout.closed)

    def test_invalid_export_intervals_do_not_render_or_modify_destination(self):
        media = self.load_media()
        dest = self.root / "clip.mp4"
        dest.write_bytes(b"existing")
        with patch.object(media, "probe", return_value=METADATA), patch.object(media.subprocess, "run") as run:
            source = media.FileSource(self.input)
            for start, end in [(-1, 1), (1, 1), (1, .5), (float("nan"), 1), (0, float("inf")), (0, 3)]:
                with self.subTest(start=start, end=end), self.assertRaises(media.MediaError):
                    source.export_clean(start, end, dest)
            run.assert_not_called()
        self.assertEqual(dest.read_bytes(), b"existing")
        self.assertCountEqual(self.root.iterdir(), [self.input, dest])

    def test_failed_or_empty_export_preserves_destination_and_removes_temporary_file(self):
        media = self.load_media()
        dest = self.root / "clip.mp4"
        dest.write_bytes(b"existing")

        def run(args, **kwargs):
            path = Path(args[-1])
            if args[0] == "ffprobe":
                duration = 2 if path == self.input.resolve() else 0
                return subprocess.CompletedProcess(args, 0, stdout=self.probe_result(duration=duration))
            path.write_bytes(b"incomplete")
            self.assertEqual(dest.read_bytes(), b"existing")
            return subprocess.CompletedProcess(args, code, stderr="encode failed")

        with patch.object(media.subprocess, "run", side_effect=run):
            source = media.FileSource(self.input)
            for code, message in [(1, "encode failed"), (0, "empty clip")]:
                with self.subTest(code=code):
                    with self.assertRaisesRegex(media.MediaError, message):
                        source.export_clean(.2, .7, dest)
                    self.assertEqual(dest.read_bytes(), b"existing")
                    self.assertCountEqual(self.root.iterdir(), [self.input, dest])

    @unittest.skipUnless(
        shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
        "requires local FFmpeg, ffprobe and NumPy",
    )
    def test_generated_portrait_decodes_pixels_and_exports_selected_interval(self):
        media = self.load_media(pixels=True)
        landscape = self.root / "landscape.mp4"
        for args in [
            ["-f", "lavfi", "-i", "color=red:s=32x16:r=10:d=1,drawbox=x=16:w=16:h=16:color=blue:t=fill",
             "-c:v", "mpeg4", str(landscape)],
            ["-display_rotation", "90", "-i", str(landscape), "-c", "copy", str(self.input)],
        ]:
            subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True, timeout=15)
        source = media.FileSource(self.input)
        stop = Event()
        frames = source.frames(stop)
        self.addCleanup(frames.close)
        first, frame = next(frames)
        self.assertEqual((first, frame.shape), (0, (32, 16, 3)))
        self.assertGreater(int(frame[4, 8, 0]), 200)  # Blue above red after rotation, in BGR.
        self.assertGreater(int(frame[27, 8, 2]), 200)
        stop.set()
        self.assertEqual(list(frames), [])
        dest = self.root / "clip.mp4"
        dest.write_bytes(b"old")
        source.export_clean(.2, .7, dest)
        self.assertAlmostEqual(media.probe(dest)["duration"], .5, places=2)
        self.assertCountEqual(self.root.iterdir(), [self.input, landscape, dest])
