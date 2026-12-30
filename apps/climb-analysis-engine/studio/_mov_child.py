"""Borrow MOV input and lend three read streams; OwnerService alone reaps."""
from contextlib import contextmanager, ExitStack
import os
from threading import Event, Lock
from types import SimpleNamespace


class MovDecoderABI:
    """FD-aware adapter for OwnerService; all five methods run on its owner thread."""

    def __init__(self, native):
        self.native = native

    def reserve(self, loan, path, options):
        loan.cap = self.native.reserve(path, options, (b"LC_ALL=C",))
        return loan

    def spawn(self, loan):
        with loan.lock:
            if not loan.active:
                raise RuntimeError("decoder descriptors withdrawn")
            self.native.spawn(loan.cap, loan.fds)
            loan.started.set()

    def owns_child(self, loan):
        return self.native.owns_child(loan.cap)

    def stop(self, loan):
        self.native.stop(loan.cap)

    def poll(self, loan):
        return self.native.poll(loan.cap)


@contextmanager
def _pipe():
    def release_writer():
        nonlocal write
        fd, write = write, None  # A failing close may already have freed the slot.
        if fd is not None:
            os.close(fd)

    read, write = os.pipe()
    try:
        with os.fdopen(read, "rb", buffering=0, closefd=False) as stream:
            yield stream, write, release_writer
    finally:
        try:
            release_writer()
        finally:
            os.close(read)


@contextmanager
def open_mov_child(owner, executable, input_fd, build_args):
    """Fixed server stdio required. Caller supplies trusted absolute binary and borrowed input.

    build_args(mapping_fd) supplies options only. Readers are pixels, diagnostics, mapping;
    wait on the job after EOF for natural status before leaving the loan.
    """
    with ExitStack() as resources:
        pipes = [resources.enter_context(_pipe()) for _ in range(3)]
        streams, writers, release = zip(*pipes)
        options = tuple(map(os.fsencode, build_args(writers[2])))
        loan = SimpleNamespace(fds=(input_fd, *writers), lock=Lock(), started=Event(), active=True)
        job = None
        try:
            with loan.lock:
                try:
                    job = owner.register((loan, os.fsencode(executable), options))
                finally:
                    loan.active = job is not None
            while not loan.started.wait(.01):
                result = job.wait(0)
                if result is not None and not loan.started.is_set():
                    raise RuntimeError(f"decoder did not start: {result}")
            for close in release:
                close()
            yield job, streams
        finally:
            # No queued spawn may use the numbers after the caller releases them.
            with loan.lock:
                loan.active = False
            if job is not None and job.wait(0) is None:
                owner.stop(job, "reader closed")
                if job.wait(3) is None:
                    raise TimeoutError("decoder cleanup pending in owner service")
