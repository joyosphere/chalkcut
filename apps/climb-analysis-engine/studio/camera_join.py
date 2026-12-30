"""Serialize the diagnostic and BGR pipes. At most one unmatched native image is held."""
from fractions import Fraction
from threading import Condition

from .live_join import LiveJoin


class CameraJoin:
    def __init__(self, device, frame_bytes):
        self.join = LiveJoin(device, frame_bytes=frame_bytes, limit=256)
        self.cv = Condition()
        self.ready = None
        self.ended = set()
        self.previous_pts = self.origin_pts = None

    def _receive(self, frames):
        if frames:
            self.ready, = frames
            self.cv.notify_all()

    def original(self, n, pts, base):
        with self.cv:
            if self.previous_pts is not None and (pts - self.previous_pts)*base > Fraction(350001, 1000000):
                raise ValueError("Camera input clock discontinuity.")
            if self.origin_pts is None:
                self.origin_pts = pts
            self.previous_pts = pts
            self._receive(self.join.original(n, pts=pts, timebase=base.as_integer_ratio(),
                                             pts_origin="avfoundation:input"))

    def mapping(self, n, source):
        with self.cv:
            self._receive(self.join.mapping(n, source))

    def end_metadata(self, stream):
        with self.cv:
            self.ended.add(stream)
            self.cv.notify_all()

    def pixels(self, n, raw):
        with self.cv:
            self._receive(self.join.pixels(n, raw))
            if not self.cv.wait_for(lambda: self.ready or len(self.ended) == 2, timeout=5):
                raise ValueError("Camera frame mapping timed out.")
            if self.ready is None:
                raise ValueError("Camera output missing source evidence at EOF.")
            frame, self.ready = self.ready, None
            if frame.stamp.epoch or frame.stamp.reason:
                raise ValueError("Camera input clock discontinuity.")
            return frame

    def finish(self):
        with self.cv:
            if not self.cv.wait_for(lambda: len(self.ended) == 2, timeout=5):
                raise ValueError("Camera metadata did not finish at EOF.")
            self.join.finish()
