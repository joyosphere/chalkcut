"""One completed synthetic MOV; the launcher/stdio matrix belongs to P4."""
from contextlib import closing
import errno
import fcntl
import os
from pathlib import Path
import resource
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from studio._mov_child import MovDecoderABI, open_mov_child
from studio._owner_service import OwnerService

sys.path.insert(0, str(ROOT / "tests"))
from test_native_fd_spec import parent_table


def read_all(pipe):
    result = bytearray()
    deadline = time.monotonic() + 3
    while select.select([pipe], [], [], max(0, deadline - time.monotonic()))[0]:
        data = os.read(pipe.fileno(), 32768)
        if not data:
            return bytes(result)
        result.extend(data)
        if time.monotonic() >= deadline:
            break
    raise AssertionError("missing pipe EOF")


class MovTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        subprocess.run([sys.executable, "-IB", ROOT / "tools/build_native_owner.py", cls.tmp], check=True)
        sys.path.insert(0, str(cls.tmp))
        try:
            import _native_owner
            cls.native = _native_owner
        finally:
            sys.path.pop(0)
        cls.ffmpeg = shutil.which("ffmpeg")
        cls.movie = cls.tmp / "synthetic.mov"
        cls.bgr = bytes(range(24))  # Two distinct 2x2 pictures at 10 Hz.
        subprocess.run([cls.ffmpeg, "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
                        "-s", "2x2", "-r", "10", "-i", "pipe:0", "-c:v", "rawvideo", cls.movie],
                       input=cls.bgr, check=True)

    def setUp(self):
        self.owner = OwnerService(MovDecoderABI(self.native))
        self.addCleanup(lambda: self.assertTrue(self.owner.drain(3)))
        self.addCleanup(self.owner.shutdown)
        self.fd = self.enterContext(self.movie.open("rb")).fileno()
        self.alias = self.enterContext(closing(os.fdopen(os.dup(self.fd), "rb"))).fileno()
        self.before = parent_table()

    def preserved(self):
        self.assertEqual(parent_table(), self.before)
        os.lseek(self.alias, 11, os.SEEK_SET)
        self.assertEqual(os.lseek(self.fd, 0, os.SEEK_CUR), 11, "borrowed description replaced")

    def test_movie_bytes_mapping_and_eof(self):
        def args(w):
            self.assertGreaterEqual(w, 3)
            return ["-nostdin", "-v", "error", "-f", "mov", "-i", f"/dev/fd/{self.fd}",
                    "-map", "0:v:0", "-stats_mux_pre", f"/dev/fd/{w}", "-stats_mux_pre_fmt",
                    "{n} {ni}", "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"]
        with open_mov_child(self.owner, self.ffmpeg, self.fd, args) as (job, pipes):
            self.assertEqual(len(pipes), 3, "missing decoder streams")
            self.assertEqual(tuple(map(read_all, pipes)), (self.bgr, b"", b"0 0\n1 1\n"))
            self.assertEqual(job.wait(3), ("reaped", 0, None))
        self.preserved()

    def test_environment_and_foreign_fd(self):
        # A native executable observes envp without a shell changing it.
        probe = self.tmp / "observe"
        subprocess.run(["cc", "-x", "c", "-", "-o", probe], check=True, input=b"""
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
int main(int n,char **a,char **e){
 return !(n==2 && e[0] && !strcmp(e[0],"LC_ALL=C") && !e[1] && fcntl(atoi(a[1]),F_GETFD)==-1);
}""")
        with patch.dict(os.environ, {"P3_SENTINEL": "not-for-child"}):
            foreign = fcntl.fcntl(self.fd, fcntl.F_DUPFD, 98)
            try:
                self.assertTrue(os.get_inheritable(foreign))
                with open_mov_child(self.owner, probe, self.fd, lambda _: [str(foreign)]) as (job, _):
                    self.assertIsNotNone(job, "no child observed environment")
                    self.assertEqual(job.wait(3), ("reaped", 0, None))
            finally:
                os.close(foreign)
        self.preserved()

    def test_register_return_interrupted(self):
        jobs = []
        register = self.owner.register
        def interrupt(spec):
            jobs.append(register(spec))
            raise KeyboardInterrupt
        with patch.object(self.owner, "register", interrupt), self.assertRaises(KeyboardInterrupt):
            with open_mov_child(self.owner, "/usr/bin/true", self.fd, lambda _: []):
                pass
        self.assertEqual(jobs[0].wait(3), ("failed", "decoder descriptors withdrawn", None))
        self.preserved()

    def test_partial_pipe_exhaustion(self):
        if not getattr(self, "isolated", False):
            subprocess.run([sys.executable, "-IB", __file__, "--emfile"], check=True, timeout=20)
            return
        # Isolated unittest invocation; restore the soft limit before any assertion/reporting.
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        first = os.dup(self.fd)
        os.close(first)
        limit = first + 4
        try:
            resource.setrlimit(resource.RLIMIT_NOFILE, (limit, hard))
            with self.assertRaises(OSError) as err:
                with open_mov_child(self.owner, self.ffmpeg, self.fd, lambda _: []):
                    pass
        finally:
            resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
        self.assertEqual(err.exception.errno, errno.EMFILE)
        self.preserved()

    def test_wrapping_builder_and_spawn_failure(self):
        fdopen = os.fdopen
        def fail_second(fd, *args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise MemoryError("wrapper")
            return fdopen(fd, *args, **kwargs)
        for where, error in (("wrap", MemoryError), ("build", ZeroDivisionError), ("spawn", RuntimeError)):
            calls = 0
            with self.subTest(where=where), patch("os.fdopen", fail_second if where == "wrap" else fdopen):
                with self.assertRaises(error):
                    with open_mov_child(self.owner, self.tmp / "missing", self.fd,
                                        lambda _: 1/0 if where == "build" else []):
                        pass
                self.preserved()

    def test_close_after_spawn_and_body_failure(self):
        for where in ("close", "body"):
            mapping = []
            replacement = []
            jobs = []
            register, close = self.owner.register, os.close
            def track(spec):
                jobs.append(register(spec))
                return jobs[-1]
            def fail_close(fd):
                close(fd)
                if where == "close" and mapping == [fd] and not replacement:
                    os.dup2(self.alias, fd, inheritable=False)
                    replacement.append(fd)
                    raise OSError("after release")
            def args(w):
                mapping.append(w)
                return ["30"]
            try:
                with self.subTest(where=where), patch.object(self.owner, "register", track), patch("os.close", fail_close):
                    with self.assertRaisesRegex(OSError, where if where == "body" else "after release"):
                        with open_mov_child(self.owner, "/bin/sleep", self.fd, args):
                            raise OSError("body")
                    self.assertEqual(len(jobs), 1, "child missing")
                    state, status, _ = jobs[0].wait(0)
                    self.assertEqual((state, os.waitstatus_to_exitcode(status)), ("reaped", -9))
                    if replacement:
                        self.assertTrue(os.path.samestat(os.fstat(replacement[0]), os.fstat(self.alias)))
            finally:
                for fd in replacement:
                    close(fd)
            self.preserved()


if __name__ == "__main__":
    if sys.argv[1:] == ["--emfile"]:
        MovTests.isolated = True
        sys.argv[1:] = ["MovTests.test_partial_pipe_exhaustion"]
    unittest.main()
