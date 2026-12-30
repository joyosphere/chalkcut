"""Only the four borrowed decoder streams may cross spawn."""
import contextlib
import errno
import fcntl
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
OBSERVER = r"""
#include <fcntl.h>
#include <stdlib.h>
#include <unistd.h>
int main(int argc, char **argv) {
    int input = atoi(argv[1]), map = atoi(argv[2]);
    char b;
    if (read(input, &b, 1) != 1 || b != 'I') return 11;
    for (int i = 1; i < argc; i++) {
        int fd = atoi(argv[i]);
        if (fd != input && fd != map && fcntl(fd, F_GETFD) != -1) {
            write(1, "leak", 4);
            return 12;
        }
    }
    if (write(1,"P",1)!=1 || write(2,"D",1)!=1 || write(map,"M",1)!=1) return 13;
    close(1); close(2); close(map);
    return read(input, &b, 1) == 1 && b == 'Q' ? 0 : 14;
}
"""


def parent_table():
    table = {}
    for fd in map(int, filter(str.isdecimal, os.listdir("/dev/fd"))):
        try:
            st = os.fstat(fd)
        except OSError:  # The directory enumeration handle is already closed.
            continue
        table[fd] = (st.st_dev, st.st_ino, fcntl.fcntl(fd, fcntl.F_GETFD),
                     fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE)
    return table


class NativeFdTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = cls.enterClassContext(tempfile.TemporaryDirectory())
        cls.exe = os.fsencode(Path(tmp).resolve() / "decoder")
        subprocess.run(["cc", "-x", "c", "-", "-o", cls.exe], input=OBSERVER.encode(), check=True)
        subprocess.run([sys.executable, "-IB", ROOT / "tools/build_native_owner.py", tmp], check=True)
        sys.path.insert(0, tmp)
        try:
            import _native_owner
            cls.native = _native_owner
        finally:
            sys.path.pop(0)

    def reap(self, record):
        end = time.monotonic() + 3
        while (status := self.native.poll(record)) is None:
            self.assertLess(time.monotonic(), end, "owned decoder not reaped")
            time.sleep(.005)
        return os.waitstatus_to_exitcode(status)

    def test_four_streams_and_live_eof(self):
        for slot in ("input", "mapping", "unused"):
            with self.subTest(first_slot=slot):
                self.check_streams(slot)

    def test_spawn_return_interrupt_reaps_decoder(self):
        for interruption in (KeyboardInterrupt("after spawn"), InterruptedError(errno.EINTR, "after spawn")):
            with self.subTest(error=type(interruption)), tempfile.TemporaryDirectory() as tmp:
                exe = Path(tmp, "observer")
                pidfile = exe.with_suffix(".pid")
                exe.write_text(f"#!{sys.executable}\nimport os, signal\nsignal.alarm(5)\n"
                               "with open(__file__ + '.tmp', 'w') as f: print(os.getpid(), file=f)\n"
                               "os.rename(__file__ + '.tmp', __file__ + '.pid')\nsignal.pause()\n")
                exe.chmod(0o700)
                def interrupt(*_):
                    raise interruption
                def profile(frame, event, arg):
                    if event == "c_return" and arg is self.native.spawn:
                        deadline = time.monotonic() + 3
                        while not pidfile.exists():
                            self.assertLess(time.monotonic(), deadline, "no decoder PID")
                            time.sleep(.005)
                        signal.raise_signal(signal.SIGUSR1)
                previous = signal.signal(signal.SIGUSR1, interrupt)
                old_profile = sys.getprofile()
                try:
                    sys.setprofile(profile)
                    with self.assertRaises(type(interruption)) as caught:
                        self.check_streams("input", os.fsencode(exe))
                    self.assertIs(caught.exception, interruption)
                    self.assertFalse(getattr(caught.exception, "__notes__", ()))
                    with self.assertRaises(ChildProcessError, msg="decoder not reaped before rescue"):
                        os.waitpid(int(pidfile.read_text()), os.WNOHANG)
                finally:
                    sys.setprofile(old_profile)
                    signal.signal(signal.SIGUSR1, previous)
                    if pidfile.exists():
                        # The child has a bounded lifetime; rescue only its PID after observation.
                        with contextlib.suppress(ChildProcessError):
                            os.waitpid(int(pidfile.read_text()), 0)
                with self.assertRaises(FileNotFoundError) as failure:
                    self.check_streams("input", os.fsencode(exe) + b".missing")
                self.assertFalse(getattr(failure.exception, "__notes__", ()))

    def check_streams(self, slot, exe=None):
        with contextlib.ExitStack() as stack:
            owned = set()
            def close_remaining():
                while owned:
                    os.close(owned.pop())
            stack.callback(close_remaining)

            def track(fd):
                owned.add(fd)
                return fd

            pipes = [tuple(track(fd) for fd in os.pipe()) for _ in range(4)]
            (inp, feed), (pixels, out), (diag, err), (rows, mapping) = pipes
            if slot != "input":
                first = inp
                inp = track(os.dup(inp))
                if slot == "mapping":
                    os.dup2(mapping, first, inheritable=False)
                    # Close the original writer before testing EOF.
                    os.close(mapping)
                    owned.remove(mapping)
                    mapping = first
            foreign = track(fcntl.fcntl(inp, fcntl.F_DUPFD, 98))
            self.assertTrue(os.get_inheritable(foreign))
            # Check original sources, read ends, and both low and high unrelated slots.
            args = tuple(str(i).encode() for i in (inp, mapping, *sorted(owned), 0, 3))
            record = self.native.reserve(exe or self.exe, args, ())
            os.set_inheritable(feed, True)
            os.write(feed, b"I")
            before = parent_table()
            try:
                self.native.spawn(record, (inp, out, err, mapping))
                self.assertEqual(parent_table(), before)
                for fd in (out, err, mapping):
                    os.close(fd)
                    owned.remove(fd)
                for fd, marker in ((pixels, b"P"), (diag, b"D"), (rows, b"M")):
                    self.assertTrue(select.select([fd], [], [], 3)[0], "decoder did not write")
                    self.assertEqual(os.read(fd, 16), marker, "wrong decoder stream")
                    self.assertTrue(select.select([fd], [], [], 3)[0], "extra writer prevents EOF")
                    self.assertEqual(os.read(fd, 1), b"")
                self.assertIsNone(self.native.poll(record), "expected EOF before decoder exit")
                os.write(feed, b"Q")
                self.assertEqual(self.reap(record), 0)
            except BaseException as original:
                try:
                    if self.native.owns_child(record):
                        self.native.stop(record)
                        self.reap(record)
                except Exception as cleanup:
                    original.add_note(f"decoder cleanup failed: {cleanup!r}")
                raise

    def test_collisions_rejected_before_spawn(self):
        with open(os.devnull, "rb") as src:
            f = src.fileno()
            for streams, error in (
                ((f, f, f, f), ValueError), ((0, f+1, f+2, f+3), ValueError),
                ((f, f+1, f+2, 2**64), OverflowError), ((f, f+1, f+2), TypeError),
                ((f, f+1, f+2, True), TypeError),
            ):
                with self.subTest(streams=streams):
                    record = self.native.reserve(b"/usr/bin/true", (), ())
                    with self.assertRaises(error, msg="invalid streams accepted"):
                        self.native.spawn(record, streams)
                        self.reap(record)  # Rescue if the contract regresses.

    def test_spawn_failure_preserves_borrowed_fds(self):
        with contextlib.ExitStack() as stack:
            streams = tuple(stack.enter_context(tempfile.TemporaryFile()).fileno() for _ in range(4))
            closed = os.dup(streams[0])
            os.close(closed)
            for path, fds, expected in (
                (self.exe + b".missing", streams, errno.ENOENT),
                (b"/usr/bin/true", (*streams[:2], closed, streams[3]), errno.EBADF),
            ):
                with self.subTest(expected=expected):
                    record = self.native.reserve(path, (), ())
                    before = parent_table()
                    with self.assertRaises(OSError, msg="failed launch accepted") as error:
                        self.native.spawn(record, fds)
                        self.reap(record)
                    self.assertEqual(error.exception.errno, expected)
                    self.assertEqual(parent_table(), before)
                    self.assertFalse(self.native.owns_child(record))
                    self.assertIsNone(self.native.stop(record))
                    with self.assertRaises(RuntimeError):
                        self.native.spawn(record, streams)


if __name__ == "__main__":
    unittest.main()
