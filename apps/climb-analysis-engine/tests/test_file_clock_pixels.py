"""Local synthetic FFmpeg oracle; not a prerequisite of the stdlib CI suite."""
from importlib.util import find_spec
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe") and find_spec("numpy"),
                     "requires local FFmpeg, ffprobe and NumPy")
class FileClockPixelTests(unittest.TestCase):
    def test_vfr_and_leading_audio_match_original_pixels_and_legacy_playback(self):
        from studio.media import FileSource
        root = Path(self.enterContext(TemporaryDirectory()))
        v, av = root / "video.mkv", root / "audio-first.mkv"

        def ffmpeg(*args):
            return subprocess.check_output(["ffmpeg", "-v", "error", *args], timeout=15)

        ffmpeg("-f", "lavfi", "-i", "nullsrc=s=32x16:r=25,geq=lum=24+24*N:cb=128:cr=128",
               "-frames:v", "7", "-vf", "settb=1/1000,setpts='5037+if(lt(N,3),30*N,"
               "if(eq(N,3),210,if(eq(N,4),230,if(eq(N,5),480,600))))'",
               "-enc_time_base", "1/1000", "-fps_mode", "passthrough", "-c:v", "ffv1", v)
        ffmpeg("-copyts", "-i", v, "-itsoffset", "4.8", "-f", "lavfi", "-i", "anullsrc=d=1",
               "-c:v", "copy", "-c:a", "pcm_s16le", av)
        original = ffmpeg("-copyts", "-i", v, "-map", "0:v:0", "-fps_mode", "passthrough",
                          "-enc_time_base", "1/1000", "-f", "rawvideo", "-pix_fmt", "bgr24", "-")
        size = 32 * 16 * 3
        pixels = [original[i:i + size] for i in range(0, len(original), size)]
        self.assertEqual(len(set(pixels)), 7)
        pts = [5037, 5067, 5097, 5247, 5267, 5517, 5637]
        for path, ids in [(v, [1, 2, 4, 4, 4, 5]), (av, [0, 0, 0, 2, 3, 4, 4, 5, 6])]:
            with self.subTest(path=path.name):
                source = FileSource(path)
                legacy = list(source.frames(Event()))
                rows = list(source.stamped_frames(Event(), max_gap_us=200_000))
                self.assertEqual([r.source_index for r in rows], ids)
                self.assertEqual([r.stamp.pts for r in rows], [pts[i] for i in ids])
                self.assertTrue(all(r.stamp.timebase == (1, 1000) for r in rows))
                self.assertEqual([r.stamp.capture_us for r in rows], [pts[i] * 1000 for i in ids])
                self.assertEqual([r.bgr.tobytes() for r in rows], [pixels[i] for i in ids])
                self.assertEqual([(r.playback_t, r.bgr.tobytes()) for r in rows],
                                 [(t, bgr.tobytes()) for t, bgr in legacy])
                self.assertEqual([r.stamp.epoch for r in rows], [int(i >= 5) for i in ids])
                self.assertEqual([r.stamp.elapsed_us for r in rows],
                                 [[None, 30000, 30000, 150000, 20000, None, 120000][i] for i in ids])

    def test_clean_preserves_vfr_b_frames_and_their_exact_presentation_times(self):
        import json
        from studio.media import FileSource, MediaError, probe
        root = Path(self.enterContext(TemporaryDirectory()))
        src, dest = root / "vfr.mp4", root / "clean.mp4"

        def ff(*args, raw=None):
            return subprocess.run(["ffmpeg", "-v", "error", *args], input=raw, capture_output=True,
                                  check=True, timeout=15).stdout

        def probe_frames(movie):
            return json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "frame=pts,pict_type:stream=time_base", "-of", "json", movie], timeout=15))

        def levels(movie):
            return ff("-i", movie, "-fps_mode", "passthrough", "-pix_fmt", "bgr24", "-f", "rawvideo", "-")[::512*3]

        # Uneven spacing and reordered packets: decoded presentation order is not packet order.
        ff("-f", "rawvideo", "-pix_fmt", "gray", "-s", "32x16", "-r", "40", "-i", "-",
           "-vf", "settb=1/1000000,setpts='floor(N/4)*100000+if(eq(mod(N,4),0),0,"
           "if(eq(mod(N,4),1),10000,if(eq(mod(N,4),2),15000,90000)))'",
           "-fps_mode", "passthrough", "-enc_time_base", "1:1000000", "-video_track_timescale", "1000000",
           "-output_ts_offset", "40", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "10",
           "-x264-params", "bframes=2:b-adapt=0:keyint=100:scenecut=0:b-intra=1", src,
           raw=b"".join(bytes([20 + (i*37 % 200)]) * 512 for i in range(96)))
        self.assertIn("B", {f["pict_type"] for f in probe_frames(src)["frames"]})
        source = FileSource(src)
        self.addCleanup(source.close)
        list(source.stamped_frames(Event(), max_gap_us=350001, require_continuous=True))
        try:
            source.export_clean(.2, 1.2, dest)
        except MediaError as exc:
            self.fail(str(exc))
        originals, clean = levels(src), levels(dest)
        self.assertEqual(len(clean), 40)
        self.assertTrue(all(abs(a-b) <= 4 for a, b in zip(clean, originals[10:50])))
        timing = probe_frames(dest)
        self.assertEqual(timing["streams"][0]["time_base"], "1/1000000")
        self.assertEqual([f["pts"] for f in timing["frames"]],
                         [n*100000 + off for n in range(10) for off in (0, 75000, 85000, 95000)])
        self.assertEqual(probe(dest)["duration"], 1.)

    def test_elementary_video_has_no_capture_time(self):
        from studio.media import FileSource
        root = Path(self.enterContext(TemporaryDirectory()))
        path = root / "no-clock.h264"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=32x16:r=10:d=0.4",
                        "-c:v", "libx264", "-f", "h264", path], check=True, timeout=15)
        source = FileSource(path)
        rows = list(source.stamped_frames(Event(), max_gap_us=200_000))
        self.assertEqual([r.stamp.reason for r in rows],
                         ["missing_time"] * 4)
        self.assertEqual([r.playback_t for r in rows], [0, .1, .2, .3])
        self.assertTrue(all(r.stamp.pts is None and r.stamp.capture_us is None for r in rows))

    def test_rotated_rectangle_matches_original_bmp_coordinates(self):
        import struct
        from contextlib import closing
        from studio.media import FileSource
        root = Path(self.enterContext(TemporaryDirectory()))
        original = root / "original.mp4"

        def ffmpeg(*args):
            return subprocess.check_output(["ffmpeg", "-v", "error", *args], timeout=15)

        ffmpeg("-f", "lavfi", "-i", "testsrc2=s=96x64:r=25:d=0.4", "-c:v", "libx264",
               "-video_track_timescale", "12800", original)
        for angle, expected in [(45, (96, 64)), (90, (64, 96)), (0, (96, 64))]:
            path = root / f"angle-{angle}.mp4"
            ffmpeg("-display_rotation", str(angle), "-i", original, "-map", "0:v:0", "-c", "copy", path)
            # Select the original picture directly, without the adapter's fps filter or pixel framing.
            bmp = ffmpeg("-i", path, "-vf", "select=eq(n\\,1)", "-frames:v", "1",
                         "-c:v", "bmp", "-pix_fmt", "bgr24", "-f", "image2pipe", "-")
            offset, = struct.unpack_from("<I", bmp, 10)
            w, h = struct.unpack_from("<ii", bmp, 18)
            self.assertEqual((w, h), expected)
            self.assertEqual(struct.unpack_from("<HI", bmp, 28), (24, 0))  # uncompressed BGR
            stride = (w * 3 + 3) & ~3
            coords = [(19, 7), (8, 38), (53, 24), (44, 51)]
            samples = [bmp[offset+(h-1-y)*stride+x*3:][:3] for x, y in coords]
            self.assertGreater(len(set(samples)), 2)
            with closing(FileSource(path).stamped_frames(Event(), max_gap_us=200_000)) as rows:
                row = next(rows)
                self.assertEqual((row.source_index, row.stamp.pts, row.stamp.timebase), (1, 512, (1, 12800)))
                with self.subTest(angle=angle, check="shape"):
                    self.assertEqual(row.bgr.shape, (h, w, 3))
                with self.subTest(angle=angle, check="coordinates"):
                    self.assertEqual([row.bgr[y, x].tobytes() for x, y in coords], samples)
