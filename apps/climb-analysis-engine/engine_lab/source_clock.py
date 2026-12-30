"""Capture-time evidence only; no device reads, processing clock, FPS, or frame counter."""

from dataclasses import dataclass, replace
from fractions import Fraction
from math import floor


@dataclass(frozen=True)
class Stamp:
    """Raw inputs plus the selected (kind, origin) and its segment-local evidence."""

    source: str
    epoch: int
    pts: int | None = None
    timebase: tuple[int, int] | None = None
    pts_origin: str | None = None
    acquisition_us: int | None = None
    acquisition_origin: str | None = None
    clock: tuple[str, str] | None = None
    capture_us: int | None = None
    elapsed_us: int | None = None
    reason: str | None = None


def _named(value):
    return isinstance(value, str) and bool(value.strip())


class SourceClock:
    """Feed one instance per source, serially, in acquisition order within a session.

    Compare exact microseconds before rounding. Floor each absolute timestamp (also
    for negative PTS); subtract those floors only within a continuous epoch. Thus
    duplicate timestamps add zero and adjacent elapsed values telescope without drift.
    """

    def __init__(self, source: str, *, max_gap_us: int):
        if not _named(source):
            raise ValueError("source must name an input")
        if type(max_gap_us) is not int or max_gap_us < 0:
            raise ValueError("max_gap_us must be a nonnegative integer")
        self._source = source
        self._max_gap_us = max_gap_us
        self._epoch = 0
        self._previous = None

    def _break(self, raw, reason):
        self._epoch += 1
        self._previous = None
        return replace(raw, epoch=self._epoch, reason=reason)

    def interrupt(self, reason: str) -> Stamp:
        """Record an explicit loss, disconnect or reconnect; no inferred drop count."""
        if not _named(reason):
            raise ValueError("input interruption requires a reason")
        return self._break(Stamp(self._source, self._epoch), reason)

    def observe(self, *, pts: int | None = None, timebase: tuple[int, int] | None = None,
                pts_origin: str | None = None, acquisition_us: int | None = None,
                acquisition_origin: str | None = None) -> Stamp:
        """Prefer source PTS. An unusable PTS/timebase is a break, not an absent PTS.

        Only supply acquisition_us from a named monotonic clock sampled at acquisition.
        A PTS clock defaults to the source's own origin. No origin is subtracted.
        """
        raw = Stamp(self._source, self._epoch, pts, timebase, pts_origin, acquisition_us, acquisition_origin)
        if pts is not None:
            origin = self._source if pts_origin is None else pts_origin
            if not _named(origin):
                return self._break(raw, "invalid_origin")
            if type(pts) is not int:
                return self._break(raw, "invalid_pts")
            if (not isinstance(timebase, tuple) or len(timebase) != 2
                    or not all(type(v) is int and v > 0 for v in timebase)):
                return self._break(raw, "invalid_timebase")
            now = Fraction(pts * timebase[0] * 1_000_000, timebase[1])
            clock = ("pts", origin)
        elif acquisition_us is not None:
            if type(acquisition_us) is not int or not _named(acquisition_origin):
                return self._break(raw, "invalid_acquisition")
            now = acquisition_us
            clock = ("acquisition", acquisition_origin)
        else:
            return self._break(raw, "missing_time")

        elapsed = reason = None
        if self._previous is not None:
            previous_clock, previous_time = self._previous
            if clock != previous_clock:
                reason = "clock_switch"
            elif now < previous_time:
                reason = "regression"
            elif now - previous_time > self._max_gap_us:
                reason = "gap"
            if reason is None:
                elapsed = floor(now) - floor(previous_time)
            else:
                self._epoch += 1
        self._previous = clock, now
        return replace(raw, epoch=self._epoch, capture_us=floor(now), elapsed_us=elapsed,
                       clock=clock, reason=reason)
