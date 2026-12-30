"""Bounded delivery of verified outputs, independent of the studio's recording queue."""
from collections import deque
from contextlib import contextmanager
from threading import Condition, Thread
from time import monotonic


class LiveQueue:
    device_loss_count = None  # No acquisition-side counter in a recorded MOV.

    def __init__(self):
        self.guard = Condition()
        self._frames = deque(maxlen=2)
        self._done = self._stopped = False
        self._error = None
        self._dropped = self._skipped = 0

    @property
    def dropped_outputs(self):
        with self.guard:
            return self._dropped

    @property
    def skipped_originals(self):
        """Unselected originals strictly between successive post-warmup selections."""
        with self.guard:
            return self._skipped

    def __iter__(self):
        return self

    def __next__(self):
        with self.guard:
            self.guard.wait_for(lambda: self._frames or self._done or self._stopped)
            if self._frames:
                return self._frames.popleft()
            if self._error:
                error, self._error = self._error, None
                raise error
            raise StopIteration

    @contextmanager
    def running(self, frames, stack, cancel, join):
        self._join, self._cancel = join, cancel
        self._cleanup_error = None

        def pump():
            previous = None
            try:
                for frame in frames:
                    with self.guard:
                        if self._stopped:
                            break
                        if previous is not None:
                            self._skipped += max(0, frame.source_index - previous - 1)
                        previous = frame.source_index
                        self._dropped += len(self._frames) == self._frames.maxlen
                        self._frames.append(frame)
                        self.guard.notify_all()
            except BaseException as exc:
                with self.guard:
                    if not self._stopped:
                        self._error = exc
            finally:
                with self.guard:
                    self._join = self._cancel = None
                try:
                    owned.close()
                except BaseException as exc:
                    self._cleanup_error = exc
                with self.guard:
                    self._done = True
                    self.guard.notify_all()

        self._thread = Thread(target=pump, name="verified-live-reader")
        owned = stack.pop_all()
        try:
            self._thread.start()
        except BaseException:
            owned.close()
            raise
        try:
            yield
        finally:
            self.stop()

    def interrupt(self, reason):
        """The boundary is original-row verification order, not physical capture time."""
        with self.guard:
            if self._join is None or self._stopped:
                raise ValueError("reader is closed")
            if isinstance(reason, str) and reason.strip():
                return self._join.interrupt(reason)
            self._request_stop()
        self.stop()
        raise ValueError("input interruption requires a reason")

    def _request_stop(self):
        if not self._stopped:
            self._stopped = True
            self._frames.clear()
            if self._cancel is not None:
                self._cancel()
            self.guard.notify_all()

    def stop(self):
        deadline = monotonic() + 4
        with self.guard:
            self._request_stop()
        self._thread.join(max(0, deadline - monotonic()))
        if self._thread.is_alive():
            raise TimeoutError("reader cleanup pending")
        if self._cleanup_error:
            raise self._cleanup_error
