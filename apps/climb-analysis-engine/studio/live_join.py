"""Serial join of original capture evidence, sampler mappings and complete BGR packets."""

from dataclasses import dataclass
from uuid import uuid4

from engine_lab.source_clock import SourceClock, Stamp


@dataclass(frozen=True)
class LiveFrame:
    output_index: int
    playback_t: float
    source_index: int
    stamp: Stamp
    bgr: bytes


class LiveJoin:
    """One connection, three serially fed streams. Numbers start at zero in each stream.

    Data calls return only newly matched frames in playback order. Feed original and
    interrupt events in capture order; only supply acquisition_us from acquisition.
    The adapter owns pipe deadlines, packet framing and native dimension verification.
    """

    def __init__(self, device, *, frame_bytes, limit):
        if any(type(n) is not int or n < 1 for n in (frame_bytes, limit)):
            raise ValueError("frame_bytes and limit must be positive integers")
        self._frame_bytes, self._limit = frame_bytes, limit
        self._closed = False
        self._clock = SourceClock(f"{device}:{uuid4().hex}", max_gap_us=350_001)
        self._stamps, self._maps, self._pixels = {}, {}, {}
        self._expected = {"original": 0, "mapping": 0, "pixels": 0}
        self._next = self._last_mapped = 0

    def _open(self):
        if self._closed:
            raise ValueError("join is closed")

    def _close(self):
        self._closed = True
        self._stamps.clear()
        self._maps.clear()
        self._pixels.clear()

    def _fail(self, reason):
        self._close()
        raise ValueError(reason)

    def _number(self, stream, index):
        self._open()
        if type(index) is not int or index != self._expected[stream]:
            self._fail(f"invalid {stream} number")
        self._expected[stream] += 1

    def original(self, index, *, pts=None, timebase=None, pts_origin=None,
                 acquisition_us=None, acquisition_origin=None):
        self._number("original", index)
        if pts is not None and pts_origin is None:
            pts_origin = ""  # The adapter must identify the input clock, not default to the join ID.
        self._stamps[index] = self._clock.observe(
            pts=pts, timebase=timebase, pts_origin=pts_origin,
            acquisition_us=acquisition_us, acquisition_origin=acquisition_origin)
        return self._drain()

    def mapping(self, index, source_index):
        self._number("mapping", index)
        if type(source_index) is not int or source_index < self._last_mapped:
            self._fail("invalid source number")
        self._last_mapped = source_index
        self._maps[index] = source_index
        return self._drain()

    def pixels(self, index, bgr):
        self._number("pixels", index)
        if type(bgr) is not bytes or len(bgr) != self._frame_bytes:
            self._fail("invalid BGR packet")
        self._pixels[index] = bgr
        return self._drain()

    def interrupt(self, reason):
        self._open()
        try:
            return self._clock.interrupt(reason)
        except ValueError:
            self._close()
            raise

    def _drain(self):
        ready = []
        while self._next in self._maps and self._next in self._pixels:
            n = self._next
            src = self._maps[n]
            if src not in self._stamps:
                break
            if self._stamps[src].capture_us is None:
                self._fail(self._stamps[src].reason)
            ready.append(LiveFrame(n, n / 10, src, self._stamps[src], self._pixels.pop(n)))
            del self._maps[n]
            self._next += 1
        # Future selections cannot rewind; older stamps matter only for pending outputs.
        if self._stamps and next(iter(self._stamps)) < self._last_mapped:
            for src in self._stamps.keys() - self._maps.values():
                if src < self._last_mapped:
                    del self._stamps[src]
        if max(len(self._stamps), len(self._maps), len(self._pixels)) > self._limit:
            self._fail("join wait limit exceeded")
        return ready

    def finish(self):
        self._open()
        if self._maps or self._pixels:
            self._fail("unmatched output at EOF")
        self._close()
        return self._clock.interrupt("eof")
