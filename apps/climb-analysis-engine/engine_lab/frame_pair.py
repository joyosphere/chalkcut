"""Local comparison of two synthetic pixel counters, not model inference."""
from typing import NamedTuple


class Frame(NamedTuple):
    frame_id: str
    capture_us: int
    pixels: bytes


class Run(NamedTuple):
    stand_in: str
    frame: Frame
    count: int


class Pair(NamedTuple):
    baseline: Run
    candidate: Run

    @property
    def matches(self) -> bool:
        return self.baseline.count == self.candidate.count


def compare_frames(left: Frame, right: Frame, baseline: str, candidate: str) -> Pair:
    """Validate both source envelopes before giving one immutable frame to both counters."""
    for frame in (left, right):
        if (type(frame) is not Frame or type(frame.frame_id) is not str
                or type(frame.capture_us) is not int or type(frame.pixels) is not bytes):
            raise TypeError("expected immutable frame ID, capture microseconds and pixel bytes")
    if left != right:
        raise ValueError("source frame ID, time or pixels differ")

    thresholds = {"synthetic-byte-ge-64": 64, "synthetic-byte-ge-128": 128}
    if baseline not in thresholds or candidate not in thresholds:
        raise ValueError("unknown synthetic stand-in")

    def run(stand_in):
        count = sum(value >= thresholds[stand_in] for value in left.pixels)
        return Run(stand_in, left, count)

    return Pair(run(baseline), run(candidate))
