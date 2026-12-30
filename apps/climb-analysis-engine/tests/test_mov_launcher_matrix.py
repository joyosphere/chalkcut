"""Real launcher, owner thread, and FFmpeg; no server socket or private media."""
import fcntl
import os
from pathlib import Path
import re
import shutil
import subprocess
import traceback
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import field_launcher_checks as launcher


ENGINE = Path(__file__).resolve().parents[1]
FRAMES = bytes(range(24))  # Two distinct 2x2 RGB frames. Oracle is independent of FFmpeg.
WITNESS = r"""
#include <fcntl.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
int main(int argc, char **argv, char **env) {
    if (argc < 3) return 120;
    unsigned char bit = getenv("P4_SENTINEL") != NULL;
    if (!env[0] || strcmp(env[0], "LC_ALL=C") || env[1]) bit |= 2;
    int fd = open(argv[1], O_WRONLY | O_CREAT | O_APPEND, 0600);
    if (fd < 0 || write(fd, &bit, 1) != 1 || close(fd)) return 121;
    execv(argv[2], argv + 2);  /* Same PID, real decoder, unchanged environment. */
    return 122;
}
"""


def decode(case):
    from field_stdio_fixture import slot
    from test_mov_child import read_all
    from test_native_fd_spec import parent_table
    from studio._mov_child import MovDecoderABI, open_mov_child
    from studio._owner_service import OwnerService
    from studio.mov_timing_owner import open_mov_timing

    sys.path.insert(0, str(case.parent))
    import _native_owner

    owner = OwnerService(MovDecoderABI(_native_owner))
    before = parent_table()
    stdio = [slot(n) for n in range(3)]
    post_loan_checked = False
    try:
        with open_mov_timing(case.parent / "synthetic.mov") as timing, (case / "reuse").open("w+b") as token:
            source, = timing.pass_fds
            writers = []

            def args(writer):
                writers.append(writer)
                return [str(case / "exec.bits"), os.environ["P4_FFMPEG"], "-nostdin", "-nostats",
                        "-copyts", *timing.inputs, "-map", "0:v:0", "-vf", "showinfo,fps=4",
                        "-stats_mux_pre", f"/dev/fd/{writer}", "-stats_mux_pre_fmt", "{n}:{ni}",
                        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]

            with os.fdopen(os.dup(source), "rb") as alias:
                borrowed = parent_table()
                with open_mov_child(owner, case.parent / "witness", source, args) as (job, streams):
                    assert [slot(n) for n in range(3)] == stdio, "server stdio changed during loan"
                    writer, = writers
                    # Do not use dup2: it would conceal a leaked writer by closing it.
                    replacement = fcntl.fcntl(token, fcntl.F_DUPFD_CLOEXEC, writer)
                    assert replacement == writer, "parent mapping writer was not released"
                    pixels, diagnostics, mapping = map(read_all, streams)
                    assert job.wait(3) == ("reaped", 0, None), "decoder did not exit cleanly"
                    assert pixels == FRAMES[:12] * 2 + FRAMES[12:] * 2, "decoded frames differ"
                    assert mapping == b"0:0\n1:0\n2:1\n3:1\n", "decoder mapping differs"
                    timebase, = re.findall(rb"config in time_base: (\d+)/(\d+)", diagnostics)
                    rows = re.findall(rb" n:\s*(\d+) pts:\s*(-?\d+) ", diagnostics)
                    assert len(rows) == 2, "missing original picture diagnostics"
                    for n, pts in rows:
                        timing.verify(0, int(n), int(pts), tuple(map(int, timebase)))
                    timing.finish()
                    (case / "streams.ok").touch(exist_ok=False)
                assert all(stream.closed for stream in streams), "reader still open"
                # In this disposable process, never close an unverified reused number.
                assert os.path.sameopenfile(replacement, token.fileno()), "replacement FD was closed or changed"
                os.lseek(replacement, 9, os.SEEK_SET)
                assert token.tell() == 9, "replacement file description changed"
                os.close(replacement)
                os.lseek(alias.fileno(), 7, os.SEEK_SET)
                assert os.lseek(source, 0, os.SEEK_CUR) == 7, "borrowed file description changed"
                assert parent_table() == borrowed, "decoder changed server descriptors"
                post_loan_checked = True
    finally:
        owner.shutdown()
        assert owner.drain(3), "owner did not drain"
    assert [slot(n) for n in range(3)] == stdio, "server stdio not restored"
    assert parent_table() == before, "server descriptors not restored"
    assert post_loan_checked, "post-loan FD checks incomplete"
    (case / "restored.ok").touch(exist_ok=False)


def server_decode():
    case = Path(os.environ["LOG"])
    try:
        decode(case)
    except Exception:
        (case / "failure").write_text(traceback.format_exc())
        raise


class MovLauncherMatrixTests(unittest.TestCase):
    def test_new_server_decodes_once_in_every_stdio_state(self):
        fixture = launcher.LauncherTests()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        fixture.prepare_stdio_probe()
        binary = str(Path(shutil.which("ffmpeg")).resolve(strict=True))
        fixture.env.update(P4_SENTINEL="synthetic", P4_FFMPEG=binary)
        subprocess.run([sys.executable, "-IB", ENGINE / "tools/build_native_owner.py", fixture.root],
                       check=True, timeout=60)
        subprocess.run(["cc", "-x", "c", "-", "-o", fixture.root / "witness"],
                       input=WITNESS.encode(), check=True, timeout=30)
        subprocess.run([binary, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
                        "-video_size", "2x2", "-framerate", "2", "-i", "pipe:0", "-c:v", "copy",
                        fixture.root / "synthetic.mov"], input=FRAMES, check=True, timeout=10)
        # Keep the real launcher and its stdio probe. Replace only the server endpoint.
        (fixture.app / "studio/server.py").write_text(
            f"import runpy, studio\nstudio.__path__.append({str(ENGINE / 'studio')!r})\n"
            f"runpy.run_path({str(Path(__file__).resolve())!r})['server_decode']()\n")
        for mask in range(8):
            with self.subTest(open_mask=mask):
                root = fixture.root / f"start-{mask}-"
                try:
                    fixture.assert_server_stdio("start", mask)
                finally:
                    if (root / "failure").exists():
                        self.fail((root / "failure").read_text())
                self.assertTrue((root / "exec.bits").exists(), "decoder never executed")
                self.assertEqual((root / "exec.bits").read_bytes(), b"\x00")
                self.assertTrue((root / "streams.ok").is_file(), "stream checks incomplete")
                self.assertTrue((root / "restored.ok").is_file(), "final FD checks incomplete")


if __name__ == "__main__":
    unittest.main()
