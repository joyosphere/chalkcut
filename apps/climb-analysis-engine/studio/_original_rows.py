"""Recorded-MOV showinfo rows before sampling. Not an acquisition or UTC clock."""
from contextlib import nullcontext
from fractions import Fraction
from itertools import pairwise
import re
from statistics import median


_FILTER = re.compile(rb"^\[(?:showinfo@)?original @ [^\]]+\]\s*")
_BASE = re.compile(rb"config in time_base: (\d+)/(\d+),")
_ROW = re.compile(rb"n:\s*(\d+)\s+pts:\s*(-?\d+)\s+.*?\bs:(\d+)x(\d+)(?=\s|$)")


class OriginalRows:
    """Per decoder. Supply open_mov_timing's verify and feed complete diagnostic lines."""

    def __init__(self, native, verify):
        self._native = native
        self._verify = verify
        self._base = None
        self._stable = []
        self._active = True
        self._ready = False

    @property
    def startup_ready(self):
        """The 60th original passed both file verification and the native cadence check."""
        return self._active and self._ready

    def feed(self, line, join, guard=nullcontext()):
        if not self._active:
            raise ValueError("original validation ended")
        prefix = _FILTER.match(line)
        if not prefix:
            return []
        body = line[prefix.end():]
        if body.startswith(b"config in"):
            self._active = False
            base = _BASE.match(body)
            if not base or min(pair := tuple(map(int, base.groups()))) < 1:
                raise ValueError("invalid original input timebase")
            self._base = pair
            self._active = True
            return []
        if not body.startswith(b"n:"):
            return []

        # Do not resume this connection if parsing, validation, cadence or the join fails.
        self._active = False
        row = _ROW.match(body)
        if not row or not self._base:
            raise ValueError("missing original metadata")
        n, pts, width, height = map(int, row.groups())
        if (width, height) != self._native:
            raise ValueError("unexpected native geometry")
        origin = self._verify(0, n, pts, self._base)
        if 15 <= n < 60:
            self._stable.append(pts * Fraction(*self._base))
            if n == 59:
                steps = [b - a for a, b in pairwise(self._stable)]
                if not (len(steps) == 44 and min(steps) > 0 and 29 <= 44 / sum(steps) <= 31
                        and 29 <= 1 / median(steps) <= 31 and max(steps) <= Fraction(3, 20)):
                    raise ValueError("invalid native cadence")
                self._stable.clear()
                self._ready = True
        # Only stamp commitment is ordered against interrupt; verification may block on I/O.
        with guard:
            ready = join.original(n, pts=pts, timebase=self._base, pts_origin=origin)
        self._active = True
        return ready
