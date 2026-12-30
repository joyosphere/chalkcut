"""Exercise the public file iterator with real short-lived, stdlib-only tool doubles."""
from contextlib import closing
from importlib import import_module
from importlib.util import find_spec
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from unittest.mock import MagicMock, patch

ENGINE = Path(__file__).resolve().parents[1]
# Keep the doubles finite even on a broken implementation.
DECODER = """
import os, sys, time
from pathlib import Path
path, rows, pixels, code, delay = sys.argv[1:]
Path(path).write_text(rows)
os.write(1, bytes.fromhex(pixels))
if code != '0':
    os.write(2, b'unsupported decoder option')
time.sleep(float(delay))
sys.exit(int(code))
"""


class FileClockTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        movie = self.root / "synthetic.mkv"
        movie.touch()
        self.enterContext(patch.object(sys, "path", [str(ENGINE), *sys.path]))
        if not find_spec("numpy"):
            self.enterContext(patch.dict(sys.modules, numpy=MagicMock()))
        self.media = import_module("studio.media")
        with patch.object(self.media, "probe", return_value=dict(width=1, height=1, fps=25, duration=1)):
            self.source = self.media.FileSource(movie)
        self.stop = Event()
        self.rows, self.size, self.code, self.delay = "0 0\n", 3, 0, 0
        self.wire = None
        self.pts = [5000, None, 5010, 5020, 1000]
        self.probe_code, self.probe_delay = 0, 0
        self.children, self.files, self.maps = [], [], []
        self.started = Event()
        spawn = subprocess.Popen

        def popen(args, **kwargs):
            if args[0] == "ffprobe":
                self.assertIn("v:0", args)
                data = dict(streams=[dict(time_base="1/1000")],
                            frames=[{} if pts is None else {"pts": pts} for pts in self.pts])
                args = [sys.executable, "-c", "import sys,time;print(sys.argv[1]);"
                        "time.sleep(float(sys.argv[2]));sys.exit(int(sys.argv[3]))",
                        json.dumps(data), str(self.probe_delay), str(self.probe_code)]
            else:
                self.assertIn("0:v:0", args)
                path = args[args.index("-stats_mux_pre") + 1]
                self.maps.append(Path(path))
                pixels = b"".join(b"P6\n1 1\n255\n" + bytes(min(3, self.size - i))
                                  for i in range(0, self.size, 3)) if self.wire is None else self.wire
                args = [sys.executable, "-c", DECODER, path, self.rows, pixels.hex(),
                        str(self.code), str(self.delay)]
            child = spawn(args, **kwargs)
            self.children.append(child)
            self.files.extend(f for f in [child.stdout, child.stderr, kwargs.get("stdin"),
                                          kwargs.get("stderr")] if hasattr(f, "closed"))
            if self.maps or self.probe_delay:
                self.started.set()
            return child

        self.enterContext(patch.object(subprocess, "Popen", side_effect=popen))

    def frames(self):
        return self.source.stamped_frames(self.stop, max_gap_us=200_000)

    def assert_released(self):
        for proc in self.children:
            self.assertIsNotNone(proc.returncode, "child was not reaped")
        self.assertTrue(all(f.closed for f in self.files), "media descriptor left open")
        self.assertFalse(any(p.exists() for p in self.maps), "temporary mapping left on disk")

    def test_missing_time_and_unselected_break_survive_sampling(self):
        for rows, expected in [("0 0\n1 1\n2 2\n3 4\n",
                                [(0, None, 5000000), (1, "missing_time", None),
                                 (1, None, 5010000), (2, "regression", 1000000)]),
                               ("0 0\n1 3\n", [(0, None, 5000000), (1, None, 5020000)])]:
            self.rows = rows
            self.size = 3 * len(expected)
            result = list(self.frames())
            self.assertEqual([(r.stamp.epoch, r.stamp.reason, r.stamp.capture_us) for r in result], expected)
            self.assert_released()

    def test_all_originals_reach_clock_before_sampling(self):
        from engine_lab.source_clock import SourceClock
        observe = SourceClock.observe
        with patch.object(SourceClock, "observe", autospec=True, side_effect=observe) as seen:
            with closing(self.frames()) as frames:
                next(frames)
                self.assertEqual([call.kwargs["pts"] for call in seen.call_args_list], self.pts)

    def test_file_change_is_not_paired_with_previous_metadata(self):
        self.rows, self.size = "0 0\n1 0\n", 6
        with closing(self.frames()) as frames:
            next(frames)
            self.source.path.write_bytes(b"changed in place")
            with self.assertRaisesRegex(self.media.MediaError, "changed"):
                next(frames)
        with self.assertRaisesRegex(self.media.MediaError, "changed"):
            list(self.frames())
        self.assert_released()

    def test_partial_frame_and_wrong_mapping_fail_closed(self):
        for rows, size in [("", 3), ("0 0\n", 0), ("0 0\n", 2), ("1 0\n", 3),
                           ("0 5\n", 3), ("0 -1\n", 3), ("0 2\n1 1\n", 6), ("0 ?\n", 3)]:
            with self.subTest(rows=rows, size=size):
                self.rows, self.size = rows, size
                with self.assertRaises(self.media.MediaError):
                    list(self.frames())
                self.assert_released()

    def test_incomplete_or_invalid_pixel_header_is_not_eof(self):
        for wire in (b"P6\n", b"P6\n0 1\n255\n", b"P6\n1 1\n65535\n", b"X" * 90):
            with self.subTest(wire=wire):
                self.wire = wire
                with self.assertRaisesRegex(self.media.MediaError, "header"):
                    list(self.frames())
                self.assert_released()

    def test_decoder_and_probe_errors_are_not_eof(self):
        self.code = 7
        with self.assertRaisesRegex(self.media.MediaError, "unsupported decoder option"):
            list(self.frames())
        self.assert_released()
        self.probe_code = 8
        with self.assertRaisesRegex(self.media.MediaError, "ffprobe"):
            list(self.frames())
        self.assert_released()

    def test_close_stop_and_consumer_exception_reap_live_child(self):
        self.delay = 1.5
        for action in ("stop", "consumer", "source"):
            with self.subTest(action=action), closing(self.frames()) as frames:
                next(frames)
                child = self.children[-1]
                self.assertIsNone(child.poll(), "fixture must still be running")
                if action == "source":
                    self.source.close()
                    self.source.close()
                elif action == "consumer":
                    with self.assertRaises(LookupError), closing(frames):
                        raise LookupError("consumer failed")
                    frames.close()
                else:
                    self.stop.set()
                    self.assertEqual(list(frames), [])
                    self.stop.clear()
                self.assert_released()
                self.assertLess(child.returncode, 0, "expected cancellation, not eventual EOF")

    def test_stop_interrupts_stalled_pixel_and_probe_reads(self):
        for stage in ("decoder", "probe"):
            with self.subTest(stage=stage):
                self.rows, self.size = "", 0
                self.delay = 1.5
                self.probe_delay = self.delay if stage == "probe" else 0
                self.started.clear()
                self.stop.clear()
                def cancel():
                    if self.started.wait(timeout=3):
                        self.stop.set()
                worker = Thread(target=cancel)
                worker.start()
                try:
                    self.assertEqual(list(self.frames()), [])
                finally:
                    worker.join(timeout=4)
                self.assert_released()
                self.assertLess(self.children[-1].returncode, 0)

    def test_closed_or_already_stopped_source_starts_no_child(self):
        self.stop.set()
        self.assertEqual(list(self.frames()), [])
        self.stop.clear()
        self.source.close()
        self.assertEqual(list(self.frames()), [])
        self.assertFalse(self.children)
