"""One in-process lifetime for trusted synthetic work, not a public Studio wrapper.

The composer validates paths and constructs a resource-free owner. Register
owner.close in the enclosing lifetime (e.g. ExitStack.callback) BEFORE calling
owner.open(). Open exactly once, on the owning thread; publish operations only
after it succeeds. Recheck the temp root inside the admitted internal Lab batch.
Never close from an admitted callback or from a Studio worker.
"""
from concurrent.futures import Future
from dataclasses import dataclass, field
from queue import SimpleQueue
from threading import Event, Lock, Thread

from studio.library import Library
from studio.service import Studio


class PairBusy(RuntimeError):
    """A previously admitted operation still owns this slot."""


class PairClosed(RuntimeError):
    """The lifetime no longer accepts work."""


@dataclass(eq=False)
class _Ticket:
    handed_off: Event = field(default_factory=Event)
    worker: Thread | None = None


def _serve(requests):
    # Only setup or an already-admitted request reaches this thread. It cannot
    # receive the main thread's SIGINT during construction, native start or return.
    while (request := requests.get()) is not None:
        future, work, args = request
        if future.set_running_or_notify_cancel():
            try:
                future.set_result(work(*args))
            except BaseException as error:
                future.set_exception(error)
        del request, future, work, args


class Lifetime:
    def __init__(self, field_root, *, admit_input, camera_factory, file_factory):
        self._lock = Lock()
        self._close_lock = Lock()
        self._owner = self._studio = None
        self._closed = self._disposed = False
        self._requests = SimpleQueue()
        self._launcher = Thread(target=_serve, args=(self._requests,),
                                daemon=True, name="synthetic-pair-launch")
        self._setup = field_root, admit_input, camera_factory, file_factory

    def open(self):
        """Activate the already-owned handle inside its caller's cleanup scope."""
        if self._closed or self._setup is None:
            raise RuntimeError("synthetic lifetime is single use")
        args, self._setup = self._setup, None
        ready = Future()
        try:
            self._launcher.start()
            self._requests.put((ready, self._open, args))
            ready.result()
        except BaseException:
            # FIFO shutdown fences even a setup request published but not yet
            # claimed. No Field resource is opened before start() returns.
            self._dispose()
            raise

    def _open(self, root, admit, camera, file):
        library = Library(root)
        try:
            self._studio = Studio(library, admit_input=admit, camera_factory=camera, file_factory=file)
        except BaseException:
            library.close()
            raise

    def _admit(self, ticket):
        with self._lock:
            if self._closed:
                raise PairClosed("synthetic pair is closed")
            if self._owner is not None:
                previous = self._owner.worker
                if previous is None or previous.is_alive():
                    raise PairBusy("synthetic pair is busy")
                previous.join(0)
            self._owner = ticket

    def _handoff(self, ticket, worker=None):
        with self._lock:
            if self._owner is ticket:
                ticket.worker = worker
                if worker is None:
                    self._owner = None
            ticket.handed_off.set()

    def _submit(self, work, args, *, live=False):
        future, ticket = Future(), _Ticket()
        try:
            self._admit(ticket)
            self._requests.put((future, self._work, (ticket, work, args, live)))
        except BaseException:
            # Before claim, cancel makes even a late queue delivery inert.
            # After claim, the independent worker alone completes the handoff.
            if future.cancel():
                self._handoff(ticket)
            raise
        return future.result()

    def _work(self, ticket, work, args, live):
        previous = self._studio._live_thread if live else None
        try:
            return work(*args)
        finally:
            worker = None
            if live:
                current = self._studio._live_thread
                if current is previous or current is None or current.ident is None:
                    self._studio._live_thread = previous
                else:
                    worker = current
            self._handoff(ticket, worker)

    def run_batch(self, work, *args):
        """Run a trusted Lab operation after admission; return its result or error."""
        return self._submit(work, args)

    def start_live(self, device, rotation, require4k, ids):
        return self._submit(self._studio.start_live, (device, rotation, require4k, ids), live=True)

    def stop_live(self):
        self._studio.stop_live()

    def close(self):
        with self._lock:
            self._closed = True
            ticket = self._owner
        if ticket is not None:
            ticket.handed_off.wait()
        self._dispose()

    def _dispose(self):
        with self._close_lock:
            if not self._disposed:
                self._requests.put(None)
                # At a pre-ident launcher interruption no setup was submitted:
                # even if the native thread starts later, it has only the sentinel.
                if self._launcher.is_alive():
                    self._launcher.join()
                if self._studio is not None:
                    self._studio.close()
                self._disposed = True
