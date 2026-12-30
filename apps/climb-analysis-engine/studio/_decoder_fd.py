"""Descriptor ownership at the decoder subprocess boundary."""
from collections.abc import Iterator
from contextlib import contextmanager
import fcntl
import os


@contextmanager
def open_decoder_fd(path: str | os.PathLike[str]) -> Iterator[int]:
    """Lend a non-stdio fd for the lifetime of the context; pass it explicitly."""
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    try:
        if fd < 3:
            low = fd
            # On dup failure fd still owns low; on close failure it owns only the copy.
            fd = fcntl.fcntl(low, fcntl.F_DUPFD_CLOEXEC, 3)
            os.close(low)
        yield fd
    finally:
        os.close(fd)
