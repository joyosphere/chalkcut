"""Synthetic, serial adapter events. No camera, FFmpeg, or processing clock."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio.live_join import LiveJoin


def time_at(pts):
    return dict(pts=pts, timebase=(1, 2_000_000), pts_origin="device-clock")


def join(limit=128):
    return LiveJoin("device-0", frame_bytes=3, limit=limit)


class LiveJoinTests(unittest.TestCase):
    def test_numbered_pixels_join_on_last_arrival_in_any_stream_order(self):
        from itertools import permutations
        for order in permutations("omp"):
            with self.subTest(order=order):
                live = join()
                feed = {"o": lambda: live.original(0, **time_at(22_000_001)),
                        "m": lambda: live.mapping(0, 0), "p": lambda: live.pixels(0, b"BGR")}
                for kind in order[:-1]:
                    self.assertEqual(feed[kind](), [])
                frames = feed[order[-1]]()
                self.assertEqual(len(frames), 1)
                frame = frames[0]
                self.assertEqual((frame.output_index, frame.playback_t, frame.source_index, frame.bgr),
                                 (0, 0., 0, b"BGR"))
                self.assertEqual((frame.stamp.pts, frame.stamp.timebase, frame.stamp.clock, frame.stamp.capture_us),
                                 (22_000_001, (1, 2_000_000), ("pts", "device-clock"), 11_000_000))

    def test_unsampled_events_change_epoch_before_the_next_selected_pixel(self):
        for bad, epoch in [(time_at(1), 1), ({}, 1), (time_at(700_005), 1),
                           (dict(acquisition_us=9, acquisition_origin="capture"), 2), ("loss", 1)]:
            with self.subTest(bad=bad):
                live = join()
                live.original(0, **time_at(2))
                if bad == "loss":
                    live.interrupt("loss")
                    index = 1
                else:
                    live.original(1, **bad)
                    index = 2
                # Following the gap continue from its new origin, not from the old segment.
                live.original(index, **time_at(700_006 if bad == time_at(700_005) else 3))
                live.mapping(0, index)
                frame, = live.pixels(0, b"new")
                self.assertEqual((frame.source_index, frame.stamp.epoch), (index, epoch))

    def test_repeated_selection_keeps_id_distinct_from_another_original_at_same_us(self):
        def read():
            live = join()
            for n in range(71):
                live.original(n, **time_at(22_000_001 + n))
            frames = []
            for n, src in enumerate([69] * 35 + [70]):
                live.pixels(n, bytes([src]) * 3)
                frames += live.mapping(n, src)
            return frames
        first, restarted = read(), read()
        self.assertNotEqual(first[0].stamp.source, restarted[0].stamp.source)
        self.assertEqual([f.source_index for f in first], [69] * 35 + [70])
        self.assertEqual([f.bgr for f in first], [b"EEE"] * 35 + [b"FFF"])
        self.assertEqual([f.playback_t for f in first], [n / 10 for n in range(36)])
        self.assertTrue(all(f.stamp is first[0].stamp for f in first[:35]))
        self.assertEqual((first[0].stamp.pts, first[-1].stamp.pts), (22_000_070, 22_000_071))
        self.assertEqual((first[-1].stamp.capture_us, first[-1].stamp.elapsed_us),
                         (first[0].stamp.capture_us, 0))

    def test_selected_invalid_time_is_not_replaced_by_another_clock(self):
        alt = dict(acquisition_us=123, acquisition_origin="capture")
        for timing, reason in [({}, "missing_time"), (dict(acquisition_us=5), "invalid_acquisition"),
                               (dict(pts=1, timebase=(1, 0), pts_origin="dev", **alt), "invalid_timebase"),
                               (dict(pts=1, timebase=(1, 30)), "invalid_origin"),
                               (dict(pts=1.5, timebase=(1, 30), pts_origin="dev", **alt), "invalid_pts")]:
            with self.subTest(reason=reason):
                live = join()
                live.pixels(0, b"bad")
                live.original(0, **timing)
                with self.assertRaisesRegex(ValueError, reason):
                    live.mapping(0, 0)
                with self.assertRaisesRegex(ValueError, "closed"):
                    live.original(1, **time_at(2))
        live = join()
        for n, timing in enumerate([dict(**time_at(42), **alt), alt]):
            live.original(n, **timing)
            live.mapping(n, n)
            frame, = live.pixels(n, b"yes")
            self.assertEqual((frame.stamp.capture_us, frame.stamp.clock, frame.stamp.epoch),
                             [(21, ("pts", "device-clock"), 0), (123, ("acquisition", "capture"), 1)][n])

    def test_each_stream_rejects_gaps_duplicates_and_noninteger_numbers(self):
        for kind in "omp":
            for indices in [(1,), (0, 0), (-1,), (False,), (0.0,)]:
                with self.subTest(kind=kind, indices=indices):
                    live = join()
                    feed = {"o": lambda i: live.original(i, **time_at(10)), "m": lambda i: live.mapping(i, 0),
                            "p": lambda i: live.pixels(i, b"bgr")}[kind]
                    with self.assertRaisesRegex(ValueError, "number"):
                        for index in indices:
                            feed(index)
                    with self.assertRaisesRegex(ValueError, "closed"):
                        live.pixels(0, b"bgr")
        for ids in [(1, 0), (-1,), (False,)]:
            with self.subTest(ids=ids), self.assertRaisesRegex(ValueError, "source number"):
                live = join()
                for n, src in enumerate(ids):
                    live.mapping(n, src)

    def test_only_complete_immutable_packets_can_wait_for_a_match(self):
        for packet in [b"xx", b"xxxx", bytearray(b"BGR")]:
            with self.subTest(packet=packet), self.assertRaisesRegex(ValueError, "BGR"):
                join().pixels(0, packet)

    def test_eof_rejects_unmatched_rows_but_allows_unsampled_originals(self):
        for missing in "omp":
            with self.subTest(missing=missing):
                live = join()
                if missing != "o":
                    live.original(0, **time_at(10))
                if missing != "m":
                    live.mapping(0, 0)
                if missing != "p":
                    live.pixels(0, b"BGR")
                with self.assertRaisesRegex(ValueError, "unmatched"):
                    live.finish()
        live = join()
        live.original(0, **time_at(10))
        end = live.finish()
        self.assertEqual((end.reason, end.epoch), ("eof", 1))
        with self.assertRaisesRegex(ValueError, "closed"):
            live.interrupt("loss")

    def test_each_waiting_stream_has_a_hard_limit(self):
        for kind in "omp":
            with self.subTest(kind=kind):
                live = join(limit=2)
                feed = {"o": lambda i: live.original(i, **time_at(i)), "m": lambda i: live.mapping(i, i),
                        "p": lambda i: live.pixels(i, b"BGR")}[kind]
                for i in range(2):
                    self.assertEqual(feed(i), [])
                with self.assertRaisesRegex(ValueError, "limit"):
                    feed(2)
        for key in ["limit", "frame_bytes"]:
            for invalid in [0, -1, 2.5, True]:
                with self.subTest(key=key, invalid=invalid), self.assertRaises(ValueError):
                    LiveJoin("d", **{"frame_bytes": 3, "limit": 2, key: invalid})

    def test_known_skips_release_history_even_while_waiting_for_pixels(self):
        import weakref
        live = join(limit=2)
        previous = None
        for group in range(400):
            base = group * 3
            live.mapping(group * 2, base)
            live.mapping(group * 2 + 1, base + 2)
            for src in range(base, base + 3):
                timing = {} if group % 2 and src == base + 1 else time_at(src * 2)
                self.assertEqual(live.original(src, **timing), [])
            for offset, src in enumerate((base, base + 2)):
                n = group * 2 + offset
                packet = bytes([offset]) * 3
                frame, = live.pixels(n, packet)
                self.assertEqual((frame.output_index, frame.source_index, frame.bgr), (n, src, packet))
                self.assertEqual((frame.stamp.pts, frame.stamp.capture_us, frame.stamp.epoch),
                                 (src * 2, src, group // 2 + (group % 2) * offset))
                if previous is not None:
                    self.assertIsNone(previous())
                previous = weakref.ref(frame.stamp)
        self.assertEqual(live.finish().reason, "eof")

    def test_queued_repeats_keep_their_epoch_across_an_unselected_gap(self):
        live = join()
        for n, src in enumerate((0, 0, 3)):
            self.assertEqual(live.mapping(n, src), [])
            self.assertEqual(live.pixels(n, bytes([src]) * 3), [])
        first, repeated = live.original(0, **time_at(0))
        self.assertEqual([f.output_index for f in (first, repeated)], [0, 1])
        self.assertEqual(live.original(1, **time_at(700_002)), [])  # exactly 350001 us
        self.assertEqual(live.original(2, **time_at(1_400_005)), [])  # half a us over
        last, = live.original(3, **time_at(1_400_007))
        self.assertEqual((first.stamp.epoch, repeated.stamp.epoch, last.stamp.epoch), (0, 0, 1))
        self.assertEqual((last.stamp.elapsed_us, last.source_index), (1, 3))

    def test_empty_interrupt_permanently_closes_connection(self):
        live = join()
        live.original(0, **time_at(1))
        with self.assertRaisesRegex(ValueError, "reason"):
            live.interrupt(" ")
        with self.assertRaisesRegex(ValueError, "closed"):
            live.original(1, **time_at(2))
