"""Bind a recorded MOV timeline and decoder input to one owned file descriptor."""
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
import os

from ._decoder_fd import open_decoder_fd
from .mov_timing import read_mov_timing


@dataclass(frozen=True)
class _Input:
    inputs: tuple[str, ...]
    pass_fds: tuple[int, ...]
    verify: Callable[[int, int, int, tuple[int, int]], str]
    finish: Callable[[], None]


def _identity(fd):
    s = os.fstat(fd)
    return s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns, s.st_size


@contextmanager
def open_mov_timing(path):
    """For a stable, completed file only. The origin is media time, not a capture clock.

    Pass inputs and pass_fds together to one decoder. Verify its original rows in
    order before delivery; call finish only at clean EOF. Reap the child before exit.
    """
    with open_decoder_fd(path) as fd:
        identity = _identity(fd)
        timing = read_mov_timing(fd)
        if _identity(fd) != identity:
            raise ValueError("MOV changed while reading timing")
        origin = "mov-media:" + ":".join(map(str, identity)) + ":v:0"
        deltas = (dt for count, dt in timing.runs for _ in range(count))
        index, expected_pts = 0, timing.first_pts
        active = True

        def begin_check():
            nonlocal active
            if not active:
                raise ValueError("MOV validation ended")
            active = False  # Any rejection, including fstat failure, is terminal.
            if _identity(fd) != identity:
                raise ValueError("MOV changed during validation")

        def verify(stream, sample, pts, timebase):
            nonlocal active, index, expected_pts
            begin_check()
            if not (all(type(v) is int for v in (stream, sample, pts))
                    and (stream, sample, pts) == (0, index, expected_pts)
                    and type(timebase) is tuple and all(type(v) is int for v in timebase)
                    and timebase == (1, timing.timescale)):
                raise ValueError("decoder row differs from recorded MOV timeline")
            delta = next(deltas, None)
            if delta is None:
                raise ValueError("extra decoder row")
            index += 1
            expected_pts += delta
            active = True
            return origin

        def finish():
            begin_check()
            if next(deltas, None) is not None:
                raise ValueError("missing decoder row")

        try:
            yield _Input(("-f", "mov", "-i", f"/dev/fd/{fd}"), (fd,), verify, finish)
        finally:
            active = False
