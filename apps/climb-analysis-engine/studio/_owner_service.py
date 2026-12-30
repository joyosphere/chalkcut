"""Private single-waiter service; no product entry point constructs it."""
from threading import Condition, Event, Thread
from types import SimpleNamespace


class _Job:
    def __init__(self):
        self._done = Event()

    def wait(self, timeout):
        """Return (outcome, raw wait status or error, first stop reason), or None."""
        if self._done.wait(timeout):
            return self._result


class OwnerService:
    def __init__(self, native):
        self._native = native
        self._cv = Condition()
        self._active = {}
        self._closed = False
        self._thread = Thread(target=self._run, name="decoder-owner", daemon=False)
        self._thread.start()

    def register(self, spec):
        with self._cv:
            if self._closed:
                raise RuntimeError("decoder admission closed")
            job = _Job()
            try:
                self._active[job] = SimpleNamespace(spec=spec, cap=None, reason=None, sent=False)
                self._cv.notify()
                return job
            except BaseException:
                # Still under the admission lock: the owner cannot have claimed this job.
                self._active.pop(job, None)
                raise

    def stop(self, job, reason):
        with self._cv:
            r = self._active.get(job)
            if r is not None and r.reason is None:
                r.reason = reason
                self._cv.notify()

    def shutdown(self):
        with self._cv:
            self._closed = True
            for r in self._active.values():
                r.reason = "shutdown" if r.reason is None else r.reason
            self._cv.notify()

    def drain(self, timeout):
        """Wait after shutdown. True means all results are available, not all reaped."""
        self._thread.join(timeout)
        with self._cv:
            return not self._thread.is_alive() and not self._active

    def _run(self):
        while True:
            with self._cv:
                self._cv.wait_for(lambda: self._active or self._closed)
                if not self._active:
                    return
                batch = list(self._active.items())
            for job, r in batch:
                result = self._step(r)
                if result is not None:
                    with self._cv:
                        job._result = (*result, r.reason)
                        del self._active[job]
                        job._done.set()
            with self._cv:
                if self._active:
                    self._cv.wait(.01)

    def _step(self, r):
        if r.cap is None:
            try:
                r.cap = self._native.reserve(*r.spec)
                with self._cv:
                    if r.reason is not None:
                        return "cancelled", None
                self._native.spawn(r.cap)
            except BaseException as exc:
                if r.cap is None or not self._native.owns_child(r.cap):
                    return "failed", str(exc)
                # Spawn may have committed LIVE before its Python return was interrupted.
                with self._cv:
                    if r.reason is None:
                        r.reason = str(exc)
        with self._cv:
            stopping = r.reason is not None
        try:
            if stopping and not r.sent:
                self._native.stop(r.cap)
                r.sent = True
            status = self._native.poll(r.cap)
        except ChildProcessError:
            return "lost", None
        except OSError:
            return None  # No terminal status; keep the capsule and retry.
        if status is not None:
            return "reaped", status
