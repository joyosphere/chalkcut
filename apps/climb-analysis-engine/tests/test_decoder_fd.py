"""Decoder FD contract, exercised in disposable processes with real descriptors."""
import errno
import fcntl
import os
from pathlib import Path
import re
import resource
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio._decoder_fd import open_decoder_fd


def assert_closed(fd):
    try:
        os.fstat(fd)
    except OSError as error:
        assert error.errno == errno.EBADF, error
    else:
        raise AssertionError(f"fd {fd} is still open")


def decoded(path, slot):
    source = path.stat()
    with open_decoder_fd(path) as fd:
        path.with_suffix(".other").replace(path)
        stdio = dict(stdin=subprocess.DEVNULL, capture_output=True, pass_fds=(fd,), timeout=10)
        stat_child = "import os,sys; s=os.fstat(int(sys.argv[1])); print(s.st_dev, s.st_ino)"
        seen = subprocess.run([sys.executable, "-c", stat_child, str(fd)], check=True, **stdio)
        inode = tuple(map(int, seen.stdout.split()))
        run = subprocess.run(["ffmpeg", "-nostdin", "-copyts", "-i", f"/dev/fd/{fd}", "-map", "0:v:0",
                              "-vf", "showinfo", "-fps_mode", "passthrough", "-f", "null", "-"], **stdio)
        rows = re.findall(rb"\bn:\s*(\d+)\s+pts:\s*(-?\d+)", run.stderr)
        expected = [(b"0", b"0"), (b"1", b"8192")]
        assert (inode, run.returncode, rows) == ((source.st_dev, source.st_ino), 0, expected), (
            slot, fd, inode, (source.st_dev, source.st_ino), run.returncode, rows)
        assert b"config in time_base: 1/16384" in run.stderr
        assert type(fd) is int and fd >= 3, fd


def shared_description(path, slot):
    # Replace the name and retain an independent handle to the *first* open description.
    real_open = os.open
    witnesses = []

    def swap_after_open(*args):
        fd = real_open(*args)
        if not witnesses:
            assert fd == slot, fd
            witnesses.append(os.dup(fd))
            path.with_suffix(".other").replace(path)
        return fd

    with patch("os.open", swap_after_open), open_decoder_fd(path) as fd:
        original, = witnesses
        os.lseek(original, 7, os.SEEK_SET)
        assert os.lseek(fd, 0, os.SEEK_CUR) == 7, "independent open description"
        assert_closed(slot)
    assert os.lseek(original, 0, os.SEEK_CUR) == 7
    os.close(original)


def flags(path, slot):
    with open_decoder_fd(path) as fd:
        status = fcntl.fcntl(fd, fcntl.F_GETFL)
        assert status & os.O_ACCMODE == os.O_RDONLY, status
        assert status & os.O_NONBLOCK, "blocking decoder fd"
        assert not os.get_inheritable(fd), "decoder fd is inheritable"


def lifetime(path, slot, *, body_error=False):
    closed = []
    real_close = os.close

    def close(fd):
        closed.append(fd)
        real_close(fd)

    class BodyError(Exception):
        pass

    with patch("os.close", close):
        try:
            with open_decoder_fd(path) as fd:
                assert os.path.samestat(os.fstat(fd), path.stat())
                if body_error:
                    raise BodyError
        except BodyError:
            assert body_error
        else:
            assert not body_error, "body error was swallowed"
    assert_closed(fd)
    expected = [slot, fd] if slot >= 0 else [fd]
    assert closed == expected, (closed, expected)


def body_failure(path, slot):
    lifetime(path, slot, body_error=True)


def no_dup_space(path, slot):
    # Leave exactly one opening below the soft limit: the empty stdio slot.
    limit = fcntl.fcntl(1, fcntl.F_DUPFD, 3)
    os.close(limit)
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    closed = []
    real_close = os.close

    def close(fd):
        assert os.path.samestat(path.stat(), os.fstat(fd))
        closed.append(fd)
        real_close(fd)

    try:
        resource.setrlimit(resource.RLIMIT_NOFILE, (limit, hard))
        with patch("os.close", close):
            try:
                with open_decoder_fd(path):
                    raise AssertionError("yielded without space for decoder fd")
            except OSError as error:
                assert error.errno == errno.EMFILE, error
    finally:
        resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
    assert_closed(slot)
    assert closed == [slot], closed


def reported_close_error(path, slot):
    # The kernel released the number before reporting failure. It now belongs
    # to the caller; retrying close would destroy that caller's descriptor.
    real_close = os.close
    closed, entered, reused = [], [], []
    source = path.stat()

    def close(fd):
        assert os.path.samestat(os.fstat(fd), source), "closed caller-owned fd"
        closed.append(fd)
        real_close(fd)
        assert_closed(fd)
        if slot == -1 or fd == slot:
            os.dup2(1, fd)
            reused.append(fd)
            raise OSError(errno.EINTR, "close after release")

    with patch("os.close", close):
        try:
            with open_decoder_fd(path) as fd:
                entered.append(fd)
        except OSError as error:
            assert error.errno == errno.EINTR, error
        else:
            raise AssertionError("close failure not reported")
    replacement, = reused
    assert os.path.samestat(os.fstat(1), os.fstat(replacement))
    if slot >= 0:
        assert not entered, "yielded after failed normalization"
        assert len(closed) == 2 and closed[0] == slot and closed[1] >= 3, closed
        assert_closed(closed[1])
    else:
        assert entered == closed == [replacement]
    real_close(replacement)


def initial_open(path, slot):
    requests = []

    def observe(event, args):
        if event == "open" and args[0] in (str(path), bytes(path)):
            requests.append(args[2])

    # The audit hook sees both os.open and built-in open in this disposable process.
    sys.addaudithook(observe)
    with open_decoder_fd(path):
        pass
    assert len(requests) == 1, ("expected one target open", requests)
    flags, = requests
    assert flags & os.O_ACCMODE == os.O_RDONLY, ("writable initial open", flags)
    assert flags & os.O_NONBLOCK, ("blocking initial open", flags)


class DecoderFdTests(unittest.TestCase):
    def run_isolated(self, probe, *vacancy_sets):
        for vacant in vacancy_sets:
            with self.subTest(vacant=vacant), TemporaryDirectory() as tmp:
                path = Path(tmp) / "source.mov"
                if probe is decoded:
                    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi",
                                    "-i", "color=s=8x4:r=2:d=1", "-c:v", "rawvideo",
                                    "-pix_fmt", "rgb24", "-video_track_timescale", "16384", path],
                                   check=True, timeout=10)
                else:
                    path.write_bytes(b"original data")
                path.with_suffix(".other").write_bytes(b"replacement")
                run = subprocess.run([sys.executable, __file__, "--probe", probe.__name__, path, *map(str, vacant)],
                                     stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
                self.assertEqual(run.returncode, 0, run.stderr.decode())

    def test_redirected_children_see_original_inode_and_mov_rows(self):
        self.run_isolated(decoded, (), (0,), (1,), (2,), (0, 1), (0, 2), (1, 2), (0, 1, 2))

    def test_path_swap_during_open_preserves_shared_offset(self):
        self.run_isolated(shared_description, (0,))

    def test_read_only_nonblocking_and_noninheritable(self):
        self.run_isolated(flags, (), (1,))

    def test_first_open_is_read_only_and_nonblocking(self):
        self.run_isolated(initial_open, (), (0,))

    def test_ordinary_exit_closes_only_owned_fds_once(self):
        self.run_isolated(lifetime, (), (0,))

    def test_body_exception_closes_only_owned_fds_once(self):
        self.run_isolated(body_failure, (), (2,))

    def test_dup_failure_closes_original_without_yielding(self):
        self.run_isolated(no_dup_space, (0,))

    def test_close_failure_preserves_reused_number(self):
        self.run_isolated(reported_close_error, (0,), ())


def run_probe(probe, path, vacant):
    stdio = [os.fstat(n) for n in range(3)]
    # Back up every stream first so no backup occupies an intended vacancy.
    saved = [(n, os.dup(n)) for n in vacant]
    for n in vacant:
        os.close(n)
    try:
        probe(path, min(vacant, default=-1))
        for n, before in enumerate(stdio):
            if n in vacant:
                assert_closed(n)
            else:
                assert os.path.samestat(before, os.fstat(n)), f"stdio {n} changed"
    finally:
        for n, backup in saved:
            os.dup2(backup, n)
            os.close(backup)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--probe"]:
        run_probe(globals()[sys.argv[2]], Path(sys.argv[3]), tuple(map(int, sys.argv[4:])))
    else:
        unittest.main()
