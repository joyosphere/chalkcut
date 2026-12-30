"""File import through the queue, Decision, clip encoder boundary and catalog."""
from bisect import bisect_right
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import subprocess
import unittest
import json
from unittest.mock import Mock, patch


class ImportClockChecks:
    def boot_clock(self):
        self.boot("submit_import")
        from studio import library, service
        from studio.engine import Decision

        self.calls = []
        self.clean = []
        self.overlays = {}
        self.force_cut = False

        class Feet:
            def __init__(engine):
                engine.decision = Decision()

            def step(engine, pixels, t):
                self.calls.append((pixels, t))
                foot = "UP" if pixels.startswith(b"U") else "DOWN"
                row = engine.decision.step(t, foot, foot)
                row["marker"] = 7
                if self.force_cut and pixels == b"D35":
                    row["cut"] = dict(takeoff=self.calls[2][1], end=self.calls[32][1], start=0)
                if row["cut"]:
                    row["event"] = "confirmed"
                return pixels, row

        class Overlay:
            def __init__(writer, path):
                writer.rows = self.overlays[path.parent.name] = []
                path.touch()

            def write(writer, frame, t):
                writer.rows.append((frame, round(t, 6)))

            def close(writer):
                pass

        def clean(start, end, path):
            self.clean.append((start, end))
            path.write_bytes(b"clean")

        self.file.export_clean = clean
        self.engine.side_effect = Feet
        for module in (service, library):
            self.enterContext(patch.object(module, "DiagnosticVideo", Overlay))

    def clock_input(self, pts, ids, up):
        from engine_lab.source_clock import SourceClock
        from studio.file_clock import FileFrame

        def pixel(i):
            return f"{'U' if i in up else 'D'}{i}".encode()

        def stamped(stop, *, max_gap_us, **options):
            self.assertEqual(max_gap_us, 350001)
            clock = SourceClock("synthetic", max_gap_us=max_gap_us)
            stamps = [clock.observe(pts=p, timebase=(1, 1_000_000)) for p in pts]
            for n, i in enumerate(ids):
                yield FileFrame(n / 10, i, stamps[i], pixel(i))

        self.file.duration = len(ids) / 10
        self.file.stamped_frames = Mock(side_effect=stamped)
        self.file.frames = Mock(side_effect=lambda stop: ((n / 10, pixel(i)) for n, i in enumerate(ids)))
        return self.upload()

    def trace(self, kind):
        rec, = (r for r in self.svc.lib.catalog() if r["kind"] == kind)
        return json.loads(self.svc.lib.asset(rec["id"], "trace.json").read_bytes()), self.overlays[rec["id"]]

    def test_three_capture_seconds_export_a_shorter_playback_clip(self):
        self.boot_clock()
        pts = [40_000_000, 40_100_000] + [40_160_000 + i * 3_000_000 // 29 for i in range(30)]
        pts += [43_160_000 + i * 125_000 for i in range(1, 10)]
        ids = [*range(36), 35, *range(36, len(pts))]  # Repeat the confirmation frame.
        job = self.clock_input(pts, ids, range(2, 31))
        self.assertEqual((job["status"], job["clips"]), ("done", 1), job["detail"])
        self.assertEqual(self.clean, [(0, 3.1)])
        trace, frames = self.trace("source-review")
        cut, = trace["cuts"]
        self.assertEqual((cut["takeoff"], cut["end"], cut["confirmedAt"]), (.2, 3.1, 3.5))
        self.assertEqual(trace["rows"][35]["evidence"]["landing_first"], 3.1)
        self.assertEqual(trace["rows"][30]["evidence"]["start"], .2)
        self.assertEqual([r["t"] for r in trace["rows"] if r.get("cut") or r.get("event")], [3.5])
        self.assertEqual(frames[35:37], [(b"D35", 3.5), (b"D35", 3.6)])
        clip, frames = self.trace("clip")
        self.assertEqual((clip["end"], frames[0], frames[-1]), (3.1, (b"D0", 0), (b"D31", 3.1)))
        self.file.frames.assert_not_called()
        before = self.svc.lib.catalog()
        short = [p - 1000*(i >= 31) for i, p in enumerate(pts)]
        self.assertEqual(self.clock_input(short, ids, range(2, 31))["clips"], 0)
        self.assertEqual(self.clean, [(0, 3.1)])
        self.assertEqual(len(self.svc.lib.catalog()), len(before) + 1)

    def test_2999_milliseconds_do_not_qualify_even_at_three_playback_seconds(self):
        self.boot_clock()
        pts = [40_000_000 + 100_000*i - 1000*(i >= 32) for i in range(42)]
        job = self.clock_input(pts, range(42), range(2, 32))
        self.assertEqual((job["status"], job["clips"], self.clean), ("done", 0, []))

    def test_export_rechecks_capture_duration_of_engine_cut(self):
        self.boot_clock()
        self.force_cut = True
        pts = [40_000_000 + 100_000*i - 1000*(i >= 32) for i in range(42)]
        job = self.clock_input(pts, range(42), range(2, 32))
        self.assertEqual((job["status"], self.clean), ("error", []))
        self.assertIn("qualifying", job["detail"])

    def test_nonzero_preroll_preserves_overlay_endpoints_and_relative_trace(self):
        self.boot_clock()
        # Only every second original is selected; immediate original deltas are 50 ms.
        pts = [40_000_000 + 50_000*i + 30_000*(i >= 20) for i in range(105)]
        job = self.clock_input(pts, range(0, 104, 2), range(30, 90))
        self.assertEqual((job["status"], self.clean), ("done", [(.5, 4.5)]))
        tr, overlay = self.trace("clip")
        self.assertEqual((overlay[0], overlay[-1]), ((b"D10", 0), (b"D90", 4)))
        self.assertEqual([(r["source_t"], r["t"]) for r in tr["rows"][::40]], [(.5, 0), (4.5, 4)])
        self.assertAlmostEqual(self.calls[15][1] - self.calls[0][1], 1.53)

    def test_duplicate_index_and_equal_capture_us_are_not_new_observations(self):
        self.boot_clock()
        pts = [40_000_000, 40_000_000] + [40_000_000 + 100_000*i for i in range(1, 10)]
        ids = [0]*31 + list(range(1, len(pts)))
        job = self.clock_input(pts, ids, {0, 1})
        self.assertEqual((job["status"], job["clips"]), ("done", 0))
        self.assertEqual([p for p, t in self.calls], [b"U0", *[f"D{i}".encode() for i in range(2, 11)]])
        trace, overlay = self.trace("source-review")
        self.assertEqual(len(trace["rows"]), len(ids))
        self.assertIsNone(trace["rows"][30].get("marker"))
        self.assertEqual(overlay[30:33], [(b"U0", 3), (b"U1", 3.1), (b"D2", 3.2)])

    def test_clock_break_aborts_even_after_cut_or_before_first_selection(self):
        self.boot_clock()
        pts = [40_000_000 + i*100_000 for i in range(43)]
        ids = list(range(43))
        self.assertEqual(self.clock_input(pts, ids, range(2, 32))["clips"], 1)
        lib = self.svc.lib

        def stored():
            return {p.relative_to(lib.clips): p.read_bytes() for p in lib.clips.rglob("*") if p.is_file()}

        prior, catalog = stored(), lib.catalog()
        for i, value, skip in [(38, None, []), (38, pts[37]-1, []), (38, pts[37]+350002, []),
                               (38, None, [38]), (0, None, [0])]:
            with self.subTest(i=i, value=value, skip=skip):
                changed = pts.copy()
                changed[i] = value
                job = self.clock_input(changed, [j for j in ids if j not in skip], range(2, 32))
                self.assertEqual((job["status"], job["clips"]), ("error", 0))
                self.assertEqual((stored(), lib.catalog()), (prior, catalog))
                self.file.frames.assert_not_called()

    def test_evicted_preroll_frame_is_not_relabelled_as_clip_start(self):
        self.boot_clock()
        from studio import library, service
        pts = [40_000_000 + 100_000*i for i in range(42)]
        with patch.object(service, "Window", lambda: library.Window(seconds=3.6)):
            job = self.clock_input(pts, range(42), range(2, 32))
        self.assertEqual((job["status"], job["clips"], self.clean), ("done", 0, []))
        self.assertIn("1 incomplete window", job["detail"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                         "requires local FFmpeg, ffprobe and NumPy")
    def test_leading_audio_is_not_a_verified_video_seek_origin(self):
        import numpy
        self.boot("submit_import")
        from studio import file_clock, media, service
        path = Path(self.enterContext(TemporaryDirectory())) / "leading.mkv"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=d=1.4",
                        "-itsoffset", "0.2", "-f", "lavfi", "-i", "color=s=32x16:r=10:d=1",
                        "-map", "1:v", "-map", "0:a", "-c:v", "ffv1", "-c:a", "pcm_s16le", path],
                       check=True, timeout=15)
        self.open_file.side_effect = media.FileSource
        with (patch.object(file_clock, "np", numpy),
              patch.object(service, "encode_preview", lambda f: (b"x", b"y"))):
            job = self.upload(path.read_bytes(), path.name)
        self.assertEqual((job["status"], job["clips"]), ("error", 0), job["detail"])
        self.assertIn("origin", job["detail"])
        self.assertEqual(self.svc.lib.catalog(), [])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                         "requires local FFmpeg, ffprobe and NumPy")
    def test_unselected_final_original_must_be_continuous(self):
        import numpy
        self.boot("submit_import")
        from engine_lab.source_clock import SourceClock
        from studio import file_clock, media, service
        path = Path(self.enterContext(TemporaryDirectory())) / "tail.mkv"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=32x16:r=50:d=1",
                        "-c:v", "ffv1", path], check=True, timeout=15)
        self.open_file.side_effect = media.FileSource
        observe = SourceClock.observe
        last = []

        def missing_tail(clock, **kw):
            last.append(kw["pts"])
            if len(last) == 50:  # fps=10 selects #47 last, not the final original #49.
                kw["pts"] = None
            return observe(clock, **kw)

        with (patch.object(file_clock, "np", numpy), patch.object(media, "np", numpy),
              patch.object(SourceClock, "observe", missing_tail),
              patch.object(service, "encode_preview", lambda f: (b"x", b"y"))):
            job = self.upload(path.read_bytes(), path.name)
        self.assertEqual((job["status"], job["clips"]), ("error", 0), job["detail"])
        self.assertIn("clock", job["detail"])
        self.assertEqual(self.svc.lib.catalog(), [])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                         "requires local FFmpeg, ffprobe and NumPy")
    def test_real_nonzero_origin_clean_seek_matches_review_pixels(self):
        import numpy
        self.boot_clock()
        from studio import file_clock, media, service
        from studio.engine import Decision
        path = Path(self.enterContext(TemporaryDirectory())) / "forty.mp4"
        # Each original is identifiable by its grayscale level.
        raw = b"".join(bytes([i*4]) * (32*16) for i in range(55))
        subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "32x16",
                        "-r", "10", "-i", "-", "-output_ts_offset", "40", "-c:v", "libx264",
                        "-pix_fmt", "yuv420p", "-crf", "0", "-bf", "0", path], input=raw, check=True, timeout=15)
        self.open_file.side_effect = media.FileSource
        decision = Decision()
        class Feet:
            def step(engine, frame, t):
                foot = "UP" if 59 <= int(frame[0, 0, 0]) < 179 else "DOWN"
                return frame, decision.step(t, foot, foot)

        self.engine.side_effect = Feet
        with (patch.object(file_clock, "np", numpy),
              patch.object(service, "encode_preview", lambda f: (bytes(f[0, 0, :1]), bytes(f[0, 0, :1])))):
            job = self.upload(path.read_bytes(), path.name)
        self.assertEqual((job["status"], job["clips"]), ("done", 1), job["detail"])
        clip, overlay = self.trace("clip")
        self.assertEqual((clip["start"], clip["end"]), (.5, 4.5))
        rec, = (r for r in self.svc.lib.catalog() if r["kind"] == "clip")
        dest = self.svc.lib.asset(rec["id"], "clean.mp4")
        pixels = subprocess.check_output(["ffmpeg", "-v", "error", "-i", dest, "-pix_fmt", "bgr24",
                                          "-f", "rawvideo", "-"], timeout=15)
        levels = pixels[::32*16*3]
        self.assertEqual(len(levels), 40)  # FFmpeg's clean interval excludes its end instant.
        self.assertLessEqual(abs(levels[0] - overlay[0][0][0]), 2)
        self.assertLessEqual(abs(levels[-1] - overlay[-2][0][0]), 2)
        self.assertLessEqual(abs(overlay[-1][0][0] - 180), 2)

    def test_inclusive_microsecond_gap_does_not_discard_takeoff(self):
        self.boot_clock()
        for gap, expected in [(350000, ("done", 1)), (350001, ("done", 1)), (350002, ("error", 0))]:
            with self.subTest(gap=gap):
                before = self.svc.lib.catalog()
                pts = [40_000_000 + i*100_000 + (gap-100_000)*(i >= 4) for i in range(45)]
                job = self.clock_input(pts, range(45), range(2, 32))
                self.assertEqual((job["status"], job["clips"]), expected, job["detail"])
                if gap == 350002:
                    self.assertEqual(self.svc.lib.catalog(), before)
                else:
                    self.assertEqual(self.clean[-1], (0, 3.2))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe")
                         and all(find_spec(m) for m in ("numpy", "cv2", "av")),
                         "requires local FFmpeg, ffprobe and the studio codecs")
    def test_published_clean_and_overlay_begin_on_same_original(self):
        import cv2
        import numpy
        import av  # Load PyAV before the synthetic request starts its five-second wait.
        import sys
        # Keep the actual codecs across boot's isolation of optional studio dependencies.
        self.enterContext(patch.object(sys, "path", [str(Path(__file__).resolve().parents[1]), *sys.path]))
        from studio.library import DiagnosticVideo, encode_preview
        self.boot("submit_import")
        from studio import file_clock, media, service, library
        from studio.engine import Decision

        for mod in (library, service):
            self.enterContext(patch.object(mod, "DiagnosticVideo", DiagnosticVideo))
        for mod, k, v in [(service, "encode_preview", encode_preview), (library, "cv2", cv2),
                          (library, "np", numpy), (file_clock, "np", numpy)]:
            self.enterContext(patch.object(mod, k, v))
        self.open_file.side_effect = media.FileSource
        folder = Path(self.enterContext(TemporaryDirectory()))

        def ff(*args, raw=None):
            return subprocess.run(["ffmpeg", "-v", "error", *args], input=raw, capture_output=True,
                                  check=True, timeout=15).stdout

        def levels(path):
            # The stored luma (Y) of each frame's first pixel. A conversion to BGR rounds differently per CPU.
            # Y spans 219 steps, not 255, so the tolerances below are 3 and 4 where BGR levels had 4 and 5.
            return ff("-i", path, "-fps_mode", "passthrough", "-pix_fmt", "yuv420p",
                      "-f", "rawvideo", "-")[::32*16*3//2]

        # Native indices: first review tick, takeoff, first landing, first clean picture.
        for fps, origin, up, down, first, start in [
                (4, 0, 5, 17, 1, .3), (7, 0, 9, 30, 2, .3), (10, 0, 15, 45, 5, .5),
                (30, 1, 46, 136, 16, .5), (50, 2, 77, 227, 27, .5)]:
            with self.subTest(fps=fps):
                path = folder / f"{fps}.mp4"
                raw = b"".join(bytes([20 + (i*37 % 200)]) * (32*16) for i in range(6*fps))
                ff("-f", "rawvideo", "-pix_fmt", "gray", "-s", "32x16", "-r", str(fps), "-i", "-",
                   "-output_ts_offset", "40", "-c:v", "libx264", "-crf", "0", "-pix_fmt", "yuv420p", path, raw=raw)
                decision = Decision()

                class Feet:
                    def step(self, frame, t):
                        foot = "UP" if up <= round(t*fps) + origin < down else "DOWN"
                        return frame, decision.step(t, foot, foot, reliable_bilateral=True)

                self.engine.side_effect = Feet
                before = {r["id"] for r in self.svc.lib.catalog()}
                job = self.upload(path.read_bytes(), path.name)
                self.assertEqual((job["status"], job["clips"]), ("done", 1), job["detail"])
                clip, = (r["id"] for r in self.svc.lib.catalog() if r["id"] not in before and r["kind"] == "clip")
                asset = lambda name: self.svc.lib.asset(clip, name)
                trace = json.loads(asset("trace.json").read_bytes())
                self.assertEqual((trace["start"], trace["end"]), (start, start + 4))
                originals, overlay, clean = map(levels, [path, asset("overlay.mp4"), asset("clean.mp4")])
                self.assertEqual(len(overlay), 41)
                self.assertAlmostEqual(overlay[0], originals[first], delta=3)
                with self.subTest(check="first original"):
                    self.assertAlmostEqual(clean[0], originals[first], delta=3)
                with self.subTest(check="duration"):
                    self.assertAlmostEqual(media.probe(asset("clean.mp4"))["duration"], trace["end"] - start)
                # Preserve every native image in the half-open interval, even above review cadence.
                self.assertEqual(len(clean), down - first)
                self.assertTrue(all(abs(a-b) <= 3 for a,b in zip(clean, originals[first:down])))
                timing = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "frame=pts_time", "-of", "json", asset("clean.mp4")], timeout=15)
                pts = [round(float(r["pts_time"])*1_000_000) for r in json.loads(timing)["frames"]]
                self.assertEqual(pts[0], 0)
                for i, pixel in enumerate(overlay[:-1]):
                    self.assertAlmostEqual(clean[bisect_right(pts, i*100_000)-1], pixel, delta=4)

                if fps == 10:
                    # Let the real encoder fail after a previous successful publication.
                    catalog, previous = self.svc.lib.catalog(), asset("clean.mp4").read_bytes()
                    run = media._run

                    def broken_encoder(args, **kwargs):
                        return run(["missing-test-encoder" if x == "libx264" else x for x in args], **kwargs)

                    decision = Decision()
                    with patch.object(media, "_run", broken_encoder):
                        failed = self.upload(path.read_bytes(), path.name)
                    self.assertEqual((failed["status"], failed["clips"]), ("error", 0))
                    self.assertIn("missing-test-encoder", failed["detail"])
                    self.assertEqual(self.svc.lib.catalog(), catalog)
                    self.assertEqual(asset("clean.mp4").read_bytes(), previous)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                         "requires local FFmpeg, ffprobe and NumPy")
    def test_short_clean_cannot_replace_a_verified_destination(self):
        import numpy
        self.boot_clock()
        from studio import file_clock, media
        from threading import Event
        root = Path(self.enterContext(TemporaryDirectory()))
        path, dest = root / "source.mp4", root / "clean.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=32x16:r=4:d=2",
                        "-c:v", "libx264", path], check=True, timeout=15)
        dest.write_bytes(b"previous")
        source = media.FileSource(path)
        self.addCleanup(source.close)
        with patch.object(file_clock, "np", numpy):
            list(source.stamped_frames(Event(), max_gap_us=350001, require_continuous=True))
        with self.assertRaisesRegex(media.MediaError, "interval"):
            source.export_clean(float("nan"), 1.3, dest)
        probe = media.probe
        for wrong in ({"duration": .75}, {"frames": 3}):
            with self.subTest(wrong=wrong), patch.object(media, "probe", side_effect=lambda p: {**probe(p), **wrong}):
                with self.assertRaisesRegex(media.MediaError, "interval"):
                    source.export_clean(.3, 1.3, dest)
                self.assertEqual(dest.read_bytes(), b"previous")
                self.assertEqual(set(root.iterdir()), {path, dest})

    def test_hidden_clean_frames_keep_capture_spacing_between_review_ticks(self):
        self.boot_clock()
        from studio.file_clock import PlaybackMap
        from types import SimpleNamespace
        mapping = PlaybackMap([SimpleNamespace(capture_us=t) for t in (0, 10000, 10000, 90000, 100000, 200000)])
        mapping.selected = [0, 0, 4, 5]
        self.assertEqual(list(mapping.clean_ticks(0, .3)),
                         [(0, 0), (1, 110000), (2, 110001), (3, 190000), (4, 200000)])
        self.assertEqual(list(mapping.clean_ticks(.1, .2)), [(0, 0), (1, 10000), (2, 10001), (3, 90000)])
