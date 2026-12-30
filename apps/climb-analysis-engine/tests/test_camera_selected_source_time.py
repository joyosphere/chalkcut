"""The sampler chooses originals; the numbered BGR bytes are an independent oracle."""
from fractions import Fraction
from http.client import parse_headers
from io import BytesIO
from queue import Empty, Queue
from threading import Event
import os
import re
import subprocess
import unittest
from unittest.mock import Mock, patch

import test_camera_queue_status as fixtures


class CameraSelectedSourceTests(unittest.TestCase):
    def setup_camera(self):
        case = fixtures.CameraQueueStatusTests()
        with patch.object(fixtures.camera_stream, "find_spec", return_value=None):
            case.setUp()
        self.addCleanup(case.doCleanups)
        src = case.camera_source()
        src._native = src.width, src.height = (16, 16)
        src.analysis_height = src.analysis_width = 16
        from studio.camera_join import CameraJoin
        src._selection = CameraJoin("synthetic", 768)
        src.fps = 30
        src.finish_capture, src.close = Mock(), Mock()
        case.open_camera.return_value = src
        return case, src

    def sample(self, offset, adjacent):
        media = fixtures.camera_stream.load_media()
        with patch.object(media, "cameras", return_value=[{"id": "0"}]), \
             patch.object(media.subprocess, "Popen", side_effect=OSError("probe")) as spawn:
            with self.assertRaises(media.MediaError):
                media.CameraSource("0", 0, False, "/unused")
        args = spawn.call_args.args[0]
        graph = args[args.index("-filter_complex") + 1]
        timing = ("if(lt(N,61),round(N*1000/30),if(eq(N,61),%d,if(eq(N,62),%d,"
                  "if(eq(N,63),2200,if(lt(N,142),2390+round((N-64)*1000/30),"
                  "if(eq(N,142),%d,5055+round((N-143)*1000/30)))))))"
                  % (2000 + offset, 2100 if adjacent else 2152, 4900 + offset))
        graph = "[0:v]settb=1/1000,setpts='90000+" + timing + "'[syn];" + graph.replace("[0:v]", "[syn]")
        preview = args[args.index("[preview]"):]
        reader, writer = os.pipe()
        with os.fdopen(reader, "rb") as mappings:
            try:
                if "-stats_mux_pre" in preview:
                    preview[preview.index("-stats_mux_pre")+1] = f"pipe:{writer}"
                result = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-f", "rawvideo", "-pix_fmt", "bgr24",
                                 "-s", "16x16", "-framerate", "30", "-i", "pipe:0", "-filter_complex",
                                 graph + ";[clean]nullsink", "-map", *preview],
                                input=b"".join(bytes([i])*768 for i in range(180)),
                                pass_fds=(writer,), capture_output=True, timeout=10, check=True)
            finally:
                os.close(writer)
            return result.stderr, result.stdout, mappings.read()

    def compare(self, offset, adjacent=False):
        case, src = self.setup_camera()
        from studio.engine import Decision
        logs, raw, mappings = self.sample(offset, adjacent)
        src._process.stderr = BytesIO(logs)
        src._log()
        src._mapping = BytesIO(mappings)
        src._read_mapping()
        self.assertTrue(src.capture_info["input_verified"], src.error)
        pts = dict((int(i), int(t)) for i,t in re.findall(
            rb"\[showinfo@capture_pts[^]]*\]\s+n:\s*(\d+)\s+pts:\s*(\d+)", logs))
        ids = list(raw[::768])
        self.assertEqual(raw, b"".join(bytes([i])*768 for i in ids))
        self.assertEqual((len(ids), pts[0], ids[21]), (63, 90000, 62 if adjacent else 61))
        self.assertEqual(ids[22:24], [63, 63])
        calls, rows, decisions = [], [], []
        engine = Decision()
        service = case.svc._live_loop.__globals__
        self.enterContext(patch.dict(service, confirmed_cut=Mock(wraps=service["confirmed_cut"])))
        qualify = Mock(wraps=service["marker_for"])
        self.enterContext(patch.dict(service, marker_for=qualify))

        def step(image, t):
            i = int(image[0][0][0])
            calls.append((i, t))
            row = engine.step(t, *(("UP",)*2 if 60 <= i < 142 else ("DOWN",)*2))
            return bytes([i]), row

        case.engine.side_effect = None
        case.engine.return_value.step.side_effect = step
        published = Queue()
        frames = src.frames

        def consume(stop):
            for frame in frames(stop):
                yield frame
                published.put(True)

        src.frames = consume
        stream = BytesIO(raw)

        def read(size):
            if stream.tell():
                try:
                    published.get(timeout=5)
                except Empty:
                    self.fail(f"Missing camera output {len(rows)}: {case.status()}")
                live = case.status()
                response = BytesIO()
                case.dispatch("/api/live.jpg", None, "", "", BytesIO, response.write)
                response.seek(0)
                self.assertIn(b" 200 ", response.readline())
                headers = parse_headers(response)
                rows.append((live["row"], response.read(), float(headers["X-Frame-Time"])))
                self.assertEqual((live["seq"], int(headers["X-Frame-Sequence"])), (len(rows),)*2)
                if cut := live["row"].get("cut"):
                    decisions.append((cut["takeoff"], cut["end"]))
            return stream.read(size)

        src._process.stdout.read.side_effect = read
        case.start()
        src._read()
        case.join()
        self.assertEqual(decisions, [] if offset < 100 else [(2., (4900+offset)/1000)])
        self.assertEqual(calls, [(i, Fraction(pts[i]-90000, 1000)) for j,i in enumerate(ids)
                                 if not j or i != ids[j-1]])
        for j, (row, pixel, header) in enumerate(rows):
            i = ids[j]
            self.assertEqual((pixel, row["t"], header), (bytes([i]), j/10, j/10))
            s = row.get("source", {})
            self.assertEqual((s.get("index"), s.get("pts"), s.get("timebase"), s.get("originPts"),
                              s.get("epoch"), s.get("output"), s.get("t")),
                             (i, pts[i], [1, 1000], 90000, 0, j, (pts[i]-90000)/1000))
            self.assertTrue(s["clock"])
            self.assertEqual(s["clock"], rows[0][0]["source"]["clock"])
        if decisions:
            samples, takeoff, end, _ = qualify.call_args.args
            self.assertEqual((takeoff, end), decisions[0])
            self.assertEqual(samples[-1].t, end)
            self.assertEqual([s.t for s in samples], [s.row["source"]["t"] for s in samples])
            confirmation, = service["confirmed_cut"].call_args.args
            self.assertEqual(confirmation["t"], confirmation["source"]["t"])
            self.assertEqual(confirmation["evidence"]["landing_first"], end)
        end = case.status()
        self.assertEqual(end["lastDecision"], "No unambiguous registered sticker. No clip saved." if decisions else None)
        self.assertEqual((src.dropped_outputs, end["saved"], end["skipped"]), (0, 0, len(decisions)))

    def test_first_pixels_can_arrive_before_cadence_verification_records_origin(self):
        _, src = self.setup_camera()
        src._selection.mapping(0, 0)
        # Interleave the raw reader inside the logger before its cadence list is updated.
        def deliver(n, pts, base):
            src._selection.original(n, pts, base)
            src._selection.end_metadata("original")
            src._selection.end_metadata("mapping")
            src._process.stdout = BytesIO(bytes(768))
            src._read()
        src._input_time_base = Fraction(1, 1000)
        try:
            src._measure_input_pts("[showinfo@capture_pts] n: 0 pts: 90000", deliver)
        except IndexError as exc:
            self.fail(f"Missing origin for the first matched frame: {exc}")
        self.assertFalse(src._queue.empty(), src.error)
        self.assertEqual(src._queue.get_nowait()[0]["originPts"], 90000)

    def test_short(self):
        self.compare(95)

    def test_exact(self):
        self.compare(100)

    def test_long(self):
        self.compare(120)

    def test_adjacent(self):
        self.compare(95, adjacent=True)

    def test_invalid_or_unmatched_mapping_blocks_output(self):
        for mapping in ("1 0", "0 -1", "0 999", "", "0 0\n1 0"):
            with self.subTest(mapping=mapping):
                _, src = self.setup_camera()
                src._process.stderr = BytesIO(("[showinfo@capture_pts] config in time_base: 1/30\n"
                    "[showinfo@capture_pts] n: 0 pts: 0\n").encode())
                src._log()
                src._mapping = BytesIO((mapping+"\n").encode() if mapping else b"")
                src._read_mapping()
                src._process.stdout = BytesIO(bytes(768))
                src._read()
                self.assertTrue(getattr(src, "_clock_discontinuous", False), src.error)

    def test_original_gap_or_wait_overflow_stops_before_any_pixels(self):
        for stamps in ([0, 400], [round(i*1000/30) for i in range(513)]):
            with self.subTest(last=stamps[-1]):
                _, src = self.setup_camera()
                log = "[showinfo@capture_pts] config in time_base: 1/1000\n" + "".join(
                    f"[showinfo@capture_pts] n: {n} pts: {pts}\n" for n, pts in enumerate(stamps))
                src._process.stderr = BytesIO(log.encode())
                src._log()
                self.assertTrue(getattr(src, "_clock_discontinuous", False), src.error)

    def test_partial_packet_and_absent_original_number_fail_closed(self):
        for rows, raw in [("n: 0 pts: 0", bytes(767)), ("n: 1 pts: 10", bytes(768))]:
            with self.subTest(rows=rows):
                _, src = self.setup_camera()
                src._process.stderr = BytesIO(("[showinfo@capture_pts] config in time_base: 1/30\n"
                    "[showinfo@capture_pts] " + rows + "\n").encode())
                src._log()
                src._mapping = BytesIO(b"0 0\n")
                src._read_mapping()
                src._process.stdout = BytesIO(raw)
                src._read()
                self.assertTrue(getattr(src, "_clock_discontinuous", False), src.error)

    def test_stalled_live_pipe_aborts_instead_of_waiting_forever(self):
        _, src = self.setup_camera()
        from queue import Empty
        from threading import Event
        src._queue = Mock()
        src._queue.get.side_effect = [Empty, AssertionError("waited again after the deadline")]
        src._mapping = BytesIO(b"0 0\n")
        src._read_mapping()
        clock = src.frames.__globals__["time"]
        with patch.object(clock, "monotonic", side_effect=[0, 30]), self.assertRaisesRegex(RuntimeError, "timed out"):
            next(src.frames(Event()))

    def test_truncated_original_diagnostic_is_not_capture_evidence(self):
        _, src = self.setup_camera()
        src._process.stderr = BytesIO(b"[showinfo@capture_pts] config in time_base: 1/30\n"
                                      b"[showinfo@capture_pts] n: 0 pts: 12")
        src._log()
        self.assertTrue(getattr(src, "_clock_discontinuous", False))

    def pending_packet_failure(self, mode, diagnostic):
        case, src = self.setup_camera()
        from studio.engine import Decision
        log, raw, mapping = self.sample(120, False)
        src._process.stderr = BytesIO(log)
        src._log()
        src._mapping = BytesIO(mapping)
        src._read_mapping()
        self.assertTrue(src.capture_info["input_verified"])
        self.assertEqual(len(src._input_pts), 60)
        pending, proceed = Event(), Event()
        # Offer the next output only after the previous one has reached the service.
        consumed = Queue()
        frames = src.frames
        def consume(stop):
            for f in frames(stop):
                yield f
                consumed.put("published")
        src.frames = consume
        decision = Decision()
        def step(image, t):
            n = int(image[0][0][0])
            row = decision.step(t, *(("UP",)*2 if 60 <= n < 142 else ("DOWN",)*2))
            return bytes([n]), row
        case.engine.side_effect = None
        case.engine.return_value.step.side_effect = step
        marker = case.svc._live_loop.__globals__["marker_for"]
        def qualify(samples, takeoff, end, allowed):
            self.assertEqual((takeoff, end), (2., 5.02))
            pending.set()
            consumed.put("candidate")
            self.assertTrue(proceed.wait(5))
            return marker(samples, takeoff, end, allowed)
        stream = BytesIO(raw)
        def read(size):
            if stream.tell() and consumed.get(timeout=5) == "candidate":
                self.assertTrue(pending.is_set())
                if mode == "bgr_read_error":
                    raise OSError("Synthetic BGR pipe read failure")
                if mode.startswith("record_then_"):
                    src._compressed = BytesIO(b"short")
                    src._record()
                return b"" if mode == "record_then_eof" else stream.read(size-1)
            return stream.read(size)
        src._process.stdout.read.side_effect = read
        submit = self.enterContext(patch.object(case.svc._export, "submit", wraps=case.svc._export.submit))
        with patch.dict(case.svc._live_loop.__globals__, marker_for=qualify):
            case.start()
            src._read()
            before = case.status()
            self.assertTrue(pending.is_set())
            proceed.set()
            case.join()
        after = case.status()
        self.assertEqual((before["seq"], after["seq"], after["skipped"], after["lastDecision"]),
                         (55, 55, 0, None))
        self.assertEqual((after["saved"], src.dropped_outputs), (0, 0))
        self.assertEqual((after["status"], after["detail"]), ("error", diagnostic))
        submit.assert_not_called()

    def test_pending_partial_packet(self):
        self.pending_packet_failure("partial", "Partial camera BGR packet at EOF.")

    def test_pending_partial_after_recording_failure(self):
        self.pending_packet_failure("record_then_partial", "Incomplete compressed recording header.")

    def test_pending_unmatched_eof_after_recording_failure(self):
        self.pending_packet_failure("record_then_eof", "Incomplete compressed recording header.")

    def test_pending_bgr_read_failure(self):
        self.pending_packet_failure("bgr_read_error", "Synthetic BGR pipe read failure")
