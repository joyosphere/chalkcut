"""Offline build and isolated, synthetic direct-child lifecycle checks."""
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


class NativeOwnerTests(unittest.TestCase):
    def test_direct_child_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(HOME=tmp, TMPDIR=tmp, LC_ALL="C", PATH="/usr/bin:/bin")
            def run(*args, check=True):
                return subprocess.run([sys.executable, "-IB", *args], env=env, cwd=tmp,
                                      timeout=15, capture_output=True, text=True, check=check)

            exe = Path(tmp, "ffmpeg")
            exe.write_text(f"#!{sys.executable}\nimport os, sys, signal\nsignal.alarm(5)\n"
                           "assert sys.argv[1:] == ['-version'] and 'HOME' not in os.environ\n"
                           "with open('pid', 'w') as out: print(os.getpid(), os.path.exists('/dev/fd/98'), file=out)\n"
                           "with open('command', 'rb', buffering=0) as cmd: sys.exit(int(cmd.read(1)))\n")
            exe.chmod(0o700)
            run(str(ROOT / "tools/build_native_owner.py"), tmp)
            for mode in ("interrupt", "natural", "lost", "missing"):
                with self.subTest(mode=mode):
                    result = run(__file__, tmp, mode, check=False)
                    self.assertEqual(result.returncode, 0, result.stderr)


def probe(tmp, mode):
    import threading
    sys.path.insert(0, tmp)
    import _native_owner as native

    class Interrupted(Exception):
        pass

    def fail(*_):
        raise Interrupted

    def interrupted_call(fn):
        # CPython c_return is before STORE_FAST: use a real signal at that boundary.
        def profile(frame, event, arg):
            if event == "c_return" and arg is fn:
                signal.raise_signal(signal.SIGUSR1)
        signal.signal(signal.SIGUSR1, fail)
        returned = object()
        unassigned = returned
        sys.setprofile(profile)
        try:
            returned = fn(record)
        except Interrupted:
            pass
        finally:
            sys.setprofile(None)
        assert returned is unassigned, "native return was assigned"

    record = native.reserve(os.fsencode(Path(tmp).resolve() / "ffmpeg"), (b"-version",), (b"LC_ALL=C",))
    if mode == "missing":
        Path("ffmpeg").unlink()
        with unittest.TestCase().assertRaises(FileNotFoundError):
            native.spawn(record)
        assert native.stop(record) is None
        with unittest.TestCase().assertRaises(RuntimeError):
            native.spawn(record)
        return

    Path(mode).mkdir()
    os.chdir(mode)
    os.mkfifo("pid")
    os.mkfifo("command")
    # Keeping both ends open also lets a failed probe release the child without PID guesses.
    cmd = os.open("command", os.O_RDWR)
    os.dup2(cmd, 98, inheritable=True)  # A foreign inheritable handle must not reach FFmpeg.
    sibling = subprocess.Popen([sys.executable, "-Ic", "input();raise SystemExit(37)"],
                               stdin=subprocess.PIPE)
    pid = None
    try:
        if mode == "interrupt":
            interrupted_call(native.spawn)
        else:
            native.spawn(record)
        with open("pid") as output:
            child, inherited = output.readline().split()
            pid = int(child)
            assert inherited == "False", "decoder inherited unrelated descriptor"
        assert native.poll(record) is None, "running child reported terminal"
        if mode == "lost":
            os.write(cmd, b"4")
            assert os.waitpid(pid, 0) == (pid, 4 << 8)
            for op in (native.stop, native.poll, native.stop):
                with unittest.TestCase().assertRaises(ChildProcessError):
                    op(record)
        else:
            denied = []
            def other_thread():
                try:
                    native.stop(record)
                except RuntimeError:
                    denied.append(True)
            thread = threading.Thread(target=other_thread)
            thread.start()
            thread.join()
            assert denied, "non-owner thread could stop child"
            if hasattr(select, "kqueue"):
                queue = select.kqueue()
                queue.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                              flags=select.KQ_EV_ADD, fflags=select.KQ_NOTE_EXIT)], 0)
            if mode == "interrupt":
                native.stop(record)
                native.stop(record)
                expected = -signal.SIGKILL
            else:
                os.write(cmd, b"6")
                expected = 6
            # A signal at the return of the successful poll cannot lose its result.
            if hasattr(select, "kqueue"):
                try:
                    assert queue.control([], 1, 2), "owned child still live before rescue"
                finally:
                    queue.close()
            else:
                deadline = time.monotonic() + 2
                while not os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT | os.WNOHANG):
                    assert time.monotonic() < deadline, "owned child still live before rescue"
                    time.sleep(.005)
            interrupted_call(native.poll)
            assert os.waitstatus_to_exitcode(native.poll(record)) == expected, "wrong child exit"
            native.stop(record)
        with unittest.TestCase().assertRaises(ChildProcessError):
            os.waitpid(pid, os.WNOHANG)
        with unittest.TestCase().assertRaises(RuntimeError):
            native.spawn(record)
        assert sibling.poll() is None, "unrelated child stopped"
        sibling.stdin.write(b"\n")
        sibling.stdin.flush()
        assert sibling.wait(2) == 37
    finally:
        os.write(cmd, b"0")
        os.close(cmd)
        if pid is not None:
            try:
                os.waitpid(pid, 0)
            except ChildProcessError:
                pass
        sibling.kill()
        sibling.wait()
        sibling.stdin.close()
        Path("pid").unlink()
        Path("command").unlink()


if __name__ == "__main__":
    if len(sys.argv) == 3:
        probe(*sys.argv[1:])
    else:
        unittest.main()
