"""Two synthetic processes: the external caller, and the first studio package import."""
import errno
import fcntl
import json
import os
from pathlib import Path
import resource
import signal
import subprocess
import sys
import time

ROOT = Path(os.environ["LOG"])


def slot(fd):
    try:
        st = os.fstat(fd)
    except OSError as exc:
        if exc.errno == errno.EBADF:
            return None
        raise
    return [st.st_dev, st.st_ino, st.st_mode, st.st_rdev,
            fcntl.fcntl(fd, fcntl.F_GETFL), fcntl.fcntl(fd, fcntl.F_GETFD)]


def wait_for(name):
    deadline = time.monotonic() + 4
    while not (ROOT / name).exists():
        if time.monotonic() > deadline:
            raise RuntimeError(f"fixture did not reach {name}")
        time.sleep(.01)


def probe():
    (ROOT / "entered").touch()
    wait_for("resume")
    observed = []
    for fd in range(3):
        state = slot(fd)
        if state is None:
            observed.append(None)
            continue
        offset = os.lseek(fd, 0, os.SEEK_CUR)
        io = os.read(fd, 1).decode() if fd == 0 else os.write(fd, f"child{fd}".encode())
        observed.append([state, offset, io])
    (ROOT / "child").write_text(json.dumps(observed))
    (ROOT / "ready").touch()
    wait_for("served")


def caller(mode, mask, command):
    # This process owns 0/1/2. The unittest runner never redirects its own slots.
    kind = os.environ.get("OUTPUT_CASE", "")
    for fd in range(3):
        path = ROOT / f"slot{fd}"
        path.write_bytes(b"0123456789")
        flags = os.O_NONBLOCK | (os.O_RDONLY if fd == 0 else os.O_WRONLY | os.O_APPEND)
        if fd == 1 and kind == "readonly":
            flags = os.O_RDONLY
        source_fd = os.open(path, flags)
        os.dup2(source_fd, fd, inheritable=mode != "cloexec")
        os.close(source_fd)
        if flags & os.O_APPEND:  # Establish the baseline after the first write (Darwin F_GETFL).
            os.write(fd, b".")
    if kind.startswith("limit"):
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (4096, 4096))
        sizes = [(1, 4096), (2, 4096 - 161)] if kind == "limit-tight1" else [(int(kind[-1]), 4096)]
        for fd, size in sizes:
            os.ftruncate(fd, size)
            os.lseek(fd, 0, os.SEEK_END)
        signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
    elif kind in ("broken", "full", "bothbroken"):
        reader, writer = os.pipe()
        os.set_blocking(writer, False)
        if kind == "full":
            try:
                while True:
                    os.write(writer, b"x")
            except BlockingIOError:
                pass
        else:
            os.close(reader)
        os.dup2(writer, 1)
        if kind == "bothbroken":
            os.dup2(writer, 2)
        os.close(writer)
    for fd in range(3):
        if not int(mask) & (1 << fd):
            os.close(fd)
    before = [slot(fd) for fd in range(3)]
    with subprocess.Popen([command, "--check"] if mode == "check" else [command]) as launcher:
        try:
            if not kind and mode in ("start", "cloexec"):
                wait_for("entered")
                assert [slot(fd) for fd in range(3)] == before
                # Only a shared open file description sees this late offset change.
                for fd, state in enumerate(before):
                    if state:
                        os.lseek(fd, fd + 3, os.SEEK_SET)
                (ROOT / "resume").touch()
            rc = launcher.wait(timeout=5)
        finally:
            if launcher.poll() is None:
                launcher.terminate()
                launcher.wait(timeout=4)
    if kind.startswith("limit"):
        assert signal.getsignal(signal.SIGXFSZ) == signal.SIG_DFL
    after = [slot(fd) for fd in range(3)]
    (ROOT / "caller").write_text(json.dumps([before, after, rc]))


if __name__ == "__main__":
    if sys.argv[1:] == ["snapshot"]:
        (ROOT / "child").write_text(json.dumps([slot(fd) for fd in range(3)]))
    else:
        caller(*sys.argv[1:])
