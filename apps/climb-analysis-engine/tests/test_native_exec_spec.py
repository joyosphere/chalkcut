"""Direct observations of the private reserve(path, args, env) spawn contract."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
# A script interpreter rewrites argv[0] and may change env. Inspect main() instead.
OBSERVER = r"""
#include <string.h>
int main(int argc, char **argv, char **env) {
    if (argc != 4 || strcmp(argv[0], argv[1]) || strcmp(argv[2], " ;$HOME\xff"))
        return 90;
    if (*argv[3]) {
        if (!env[0] || strcmp(env[0], argv[3]) || env[1]) return 91;
    } else if (env[0]) return 92;
    return ID;
}
"""


class NativeExecSpecTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(work.cleanup)
        cls.tmp = Path(work.name).resolve()
        subprocess.run([sys.executable, "-IB", ROOT / "tools/build_native_owner.py",
                        cls.tmp], check=True)
        sys.path.insert(0, str(cls.tmp))
        try:
            import _native_owner
            cls.native = _native_owner
        finally:
            sys.path.pop(0)

    def exitcode(self, record):
        try:
            self.native.spawn(record)
            deadline = time.monotonic() + 5
            while (status := self.native.poll(record)) is None:
                self.assertLess(time.monotonic(), deadline, "child did not exit")
                time.sleep(.005)
            return os.waitstatus_to_exitcode(status)
        except BaseException as original:
            try:
                self.native.stop(record)
                # stop sends SIGKILL but does not wait for a live child to exit.
                deadline = time.monotonic() + 5
                while self.native.poll(record) is None:
                    self.assertLess(time.monotonic(), deadline, "child was not reaped")
                    time.sleep(.005)
            except Exception as cleanup:
                original.add_note(f"decoder cleanup failed: {cleanup!r}")
            raise

    def test_timeout_reaps_only_its_child(self):
        work = self.enterContext(tempfile.TemporaryDirectory(dir=self.tmp))
        pidfile = Path(work, "timeout.pid")
        script = ("import os, sys, time; p = sys.argv[1]; "
                  "open(p + '.tmp', 'w').write(str(os.getpid())); "
                  "os.rename(p + '.tmp', p); time.sleep(30)")
        path = os.fsencode(sys.executable)
        record = self.native.reserve(path, (b"-Ic", script.encode(), os.fsencode(pidfile)), ())
        clock = time.monotonic
        def expired_deadline():
            # The first clock read is after spawn. Expire only once the PID is known.
            limit = clock() + 5
            while not pidfile.exists():
                self.assertLess(clock(), limit, "child did not publish PID")
                time.sleep(.005)
            return clock() - 10

        with subprocess.Popen([sys.executable, "-Ic", "input(); raise SystemExit(37)"],
                              stdin=subprocess.PIPE) as sibling:
            try:
                # Only backdate the start; cleanup uses a real, advancing deadline.
                ticks = iter((expired_deadline,))
                with patch.object(time, "monotonic", lambda: next(ticks, clock)()):
                    with self.assertRaisesRegex(AssertionError, "child did not exit"):
                        self.exitcode(record)
                pid = int(pidfile.read_text())
                with self.assertRaises(ChildProcessError, msg="timeout left a waitable child"):
                    os.waitpid(pid, os.WNOHANG)
                self.assertIsNone(sibling.poll())
                sibling.communicate(b"\n", timeout=5)
                self.assertEqual(sibling.returncode, 37)
            finally:
                sibling.kill()
                if pidfile.exists():
                    # Rescue after observation, never part of the success oracle.
                    try:
                        os.waitpid(int(pidfile.read_text()), 0)
                    except ChildProcessError:
                        pass

    @patch.dict(os.environ, {"CHALKCUT_PARENT_ONLY": "must not reach the decoder"})
    def test_selects_two_absolute_binaries_with_exact_argv_and_env(self):
        for identity, env in ((41, (b"LC_ALL=POSIX",)), (42, ())):
            with self.subTest(identity=identity):
                path = os.fsencode(self.tmp / f"trusted probe {identity}")
                subprocess.run(["cc", "-x", "c", "-", f"-DID={identity}", "-o", path],
                               input=OBSERVER.encode(), check=True)
                args = (path, b" ;$HOME\xff", env[0] if env else b"")
                record = self.native.reserve(path, args, env)
                self.assertEqual(self.exitcode(record), identity)

    def test_rejects_invalid_spec_at_reserve(self):
        for path, args, env in (
            (b"ffmpeg", (), ()), (b"/x\0y", (), ()), (b"/x", (b"a\0b",), ()),
            (b"/x", (), (b"LC_ALL=C\0x",)), (b"/x", (), (b"PATH=/bin",)),
            (b"/x", (), (b"LC_ALL",)), (b"/x", (), (b"LC_ALL=C", b"LC_ALL=C")),
        ):
            with self.subTest(path=path, args=args, env=env), self.assertRaises(ValueError):
                self.native.reserve(path, args, env)

    def test_installed_ffmpeg_exits_normally(self):
        # Test discovery only. The extension has no search path or default decoder.
        path = shutil.which("ffmpeg")
        if not path:
            self.skipTest("no FFmpeg installed")
        record = self.native.reserve(os.fsencode(Path(path).resolve()), (b"-version",),
                                     (b"LC_ALL=C",))
        self.assertEqual(self.exitcode(record), 0)


if __name__ == "__main__":
    unittest.main()
