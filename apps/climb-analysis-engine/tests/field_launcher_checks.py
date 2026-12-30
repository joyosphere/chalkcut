from contextlib import suppress
import fcntl
import http.client
import json
import os
from pathlib import Path
import shutil
import urllib.request
import socket
import signal
import subprocess
import sys
import tempfile
import time
import unittest

COMMAND = Path(__file__).resolve().parents[1] / "Open Field Console.command"
URL = "http://127.0.0.1:9371"
FIXTURE = Path(__file__).with_name("field_stdio_fixture.py")
NOTICES = {"check": "Local models and Python dependencies are ready. Camera is off.\n",
           "start": f"Field Studio: {URL}/ (Ctrl-C to stop)\n",
           "reuse": f"Field Studio is already running: {URL}/\n"
                    "For future live reader support, stop the existing server and restart it with Open Field Console.command.\n"}


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="field fixture ")))
        self.app = self.root / "engine directory"
        self.app.mkdir()
        self.cmd = Path(shutil.copy2(COMMAND, self.app))
        self.bin = self.root / "tools"
        self.bin.mkdir()
        self.env = dict(PATH=str(self.bin), HOME=str(self.root), LOG=str(self.root),
                        TMPDIR=str(self.root), LC_ALL="C",
                        FIXTURE_PY=sys.executable, CHALKCUT_PORT="9371", CHALKCUT_PYTHON="./operator python")
        for name in ("sleep", "dirname", "rm", "mktemp"):
            (self.bin / name).symlink_to(shutil.which(name))
        for name in ("ffprobe", "ffmpeg", "open"):
            self.stub(self.bin / name, f'echo "$*" >> "$LOG/{name}"')
        self.stub(self.bin / "curl", """printf '%s\n' "$@" >> "$LOG/probe"
case "$*" in */api/launch-id) echo '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'; exit;; esac
[ -f "$LOG/ready" ] && printf '{"service":"chalkcut-field-console"}'""")
        (self.app / "av.py").touch()
        (self.app / "studio").mkdir()
        (self.app / "studio/engine.py").write_text('import os\ndef Engine(): raise SystemExit(int(os.environ.get("CHECK_RC", 0)))')
        self.stub(self.app / "operator python", """echo "$PWD|$CHALKCUT_MODEL_DIR|$*" >> "$LOG/python"
[ "$1" = -m ] || exec "$FIXTURE_PY" -S "$@"
[ "$ALLOW_SERVER" = 1 ] || exit 9
trap 'echo stopped > "$LOG/stopped"; exit 0' TERM
echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >&3
echo $$ > "$LOG/pid"; : > "$LOG/ready"
while :; do sleep .05; done""")

    def stub(self, path, body):
        path.write_text("#!/bin/sh\n" + body + "\n")
        path.chmod(0o755)

    def invoke(self, *args, **env):
        return subprocess.run([self.cmd, *args], cwd=self.root, env=self.env | env,
                              capture_output=True, text=True, timeout=4)

    def test_check_only(self):
        result = self.invoke("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.root / "python").exists(), "check must invoke the selected interpreter")
        self.assertIn(str(self.app) + "|" + str(self.app / "models") + "|", (self.root / "python").read_text())
        self.assertNotEqual(self.invoke("--check", CHECK_RC="7").returncode, 0)
        self.assertFalse(any((self.root / f).exists() for f in ("pid", "probe", "open")))

    def stdio_case(self, mode, mask, **env):
        root = self.root / f"{mode}-{mask}-{env.get('OUTPUT_CASE', '')}"
        root.mkdir()
        if mode == "reuse":
            (root / "ready").touch()
        result = subprocess.run([sys.executable, "-BS", FIXTURE, mode, str(mask), self.cmd],
                                cwd=root, env=self.env | dict(LOG=str(root), CHALKCUT_NO_OPEN="1") | env,
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=12)
        self.assertEqual(result.returncode, 0, result.stderr)
        before, after, rc = json.loads((root / "caller").read_text())
        for fd, state in enumerate(before):
            self.assertEqual(state is not None, bool(mask & (1 << fd)))
            if state is not None:
                self.assertEqual(state[-1], fcntl.FD_CLOEXEC if mode == "cloexec" else 0)
        self.assertEqual(after, before, "the caller keeps its own slots and flags")
        return root, before, rc

    def prepare_stdio_probe(self):
        shutil.copyfile(FIXTURE, self.app / "probe.py")
        (self.app / "studio/__init__.py").write_text('from probe import probe; import os; os.write(3, b"a"*32+b"\\n"); probe()')
        (self.app / "studio/server.py").touch()
        self.stub(self.app / "operator python", 'exec "$FIXTURE_PY" -BS "$@"')
        self.stub(self.bin / "curl", '''[ -f "$LOG/ready" ] || exit 1
printf '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'
: > "$LOG/served"''')

    def assert_server_stdio(self, mode, mask):
        root, before, rc = self.stdio_case(mode, mask)
        null = os.stat(os.devnull)
        for fd, entry in enumerate(json.loads((root / "child").read_text())):
            inherited = before[fd] is not None and mode != "cloexec"
            with self.subTest(fd=fd):
                self.assertIsNotNone(entry, "the server must have a usable stream")
                state, offset, io = entry
                if inherited:
                    self.assertEqual(state, before[fd], "same file identity and full flags")
                    self.assertEqual(offset, fd + 3, "must share the caller's open file description")
                else:
                    self.assertEqual(state[:4], [null.st_dev, null.st_ino, null.st_mode, null.st_rdev])
                    self.assertEqual(state[4] & os.O_ACCMODE, os.O_WRONLY if fd else os.O_RDONLY)
                if fd == 0:
                    self.assertEqual(io, "3" if inherited else "")
                else:
                    self.assertEqual(io, 6)
                    self.assertEqual(f"child{fd}" in (root / f"slot{fd}").read_text(), inherited)
        self.assertEqual(rc, 0, "the launcher must wait and exit normally")
        self.assertEqual("Ctrl-C" in (root / "slot1").read_text(), bool(mask & 2) and mode != "cloexec")

    def test_new_server_stdio_matrix(self):
        self.prepare_stdio_probe()
        for mask in range(8):
            with self.subTest(mask=mask):
                self.assert_server_stdio("start", mask)

    def test_exec_closes_non_inheritable_stdio(self):
        self.prepare_stdio_probe()
        self.assert_server_stdio("cloexec", 7)

    def test_reuse_explains_restart_on_available_output(self):
        for mask in (7, 5, 1):
            with self.subTest(mask=mask):
                root, _, rc = self.stdio_case("reuse", mask)
                self.assertEqual(rc, 0)
                self.assertFalse((root / "python").exists())
                if mask != 1:
                    notice = (root / ("slot1" if mask & 2 else "slot2")).read_text()
                    self.assertEqual(notice, "0123456789." + NOTICES["reuse"])

    def test_check_without_stdout(self):
        root, _, rc = self.stdio_case("check", 5)
        self.assertEqual(rc, 0)
        self.assertFalse((root / "probe").exists())

    def notice_case(self, mode, mask, kind, open_fails=False):
        self.stub(self.bin / "open", '''{ /bin/sh -c 'kill -"$NOTICE_SIGNAL" $$; exit 42'; } 2>/dev/null
echo "$?" > "$LOG/open-signal"
echo "$1" > "$LOG/open"; exit "$OPEN_RC"''')
        self.stub(self.app / "operator python", """echo "$1" >> "$LOG/python"
trap ': > "$LOG/stopped"; exit 7' TERM
{ /bin/sh -c 'kill -"$NOTICE_SIGNAL" $$; exit 42'; } 2>/dev/null
echo "$?" > "$LOG/python-signal"
[ "$1" = -m ] || exit 0
echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >&3
"$FIXTURE_PY" -BS "$FIXTURE" snapshot || exit 6
: > "$LOG/ready"
i=0; while [ ! -f "$LOG/open" ] && [ "$i" -lt 100 ]; do sleep .02; i=$((i+1)); done
exit 23""")
        root, before, rc = self.stdio_case(mode, mask, OUTPUT_CASE=kind, FIXTURE=str(FIXTURE),
                                           CHALKCUT_NO_OPEN="0", OPEN_RC=str(int(open_fails)),
                                           NOTICE_SIGNAL="XFSZ" if kind.startswith("limit") else "PIPE")
        self.assertFalse((root / "stopped").exists(), "no TERM for a notice failure")
        self.assertEqual(rc, 23 if mode == "start" else 0, "preserve the operation's exit status")
        called = (root / "python").read_text().splitlines() if (root / "python").exists() else []
        self.assertEqual(called, {"reuse": [], "start": ["-m"], "check": ["-c"]}[mode])
        self.assertEqual((root / "open").exists(), mode != "check")
        status = str(128 + (signal.SIGXFSZ if kind.startswith("limit") else signal.SIGPIPE))
        for tool in {"reuse": ["open"], "check": ["python"], "start": ["open", "python"]}[mode]:
            self.assertEqual((root / f"{tool}-signal").read_text().strip(), status)
        if mode == "start":
            for fd, child in enumerate(json.loads((root / "child").read_text())):
                if before[fd] is not None:
                    self.assertEqual(child, before[fd])
                else:
                    self.assertEqual(child[3], os.stat(os.devnull).st_rdev)
        return root

    def test_notice_write_failure_preserves_operation(self):
        for kind in ("readonly", "full", "broken", "bothbroken"):
            for mode, notice in NOTICES.items():
                with self.subTest(kind=kind, mode=mode):
                    root = self.notice_case(mode, 7, kind)
                    if kind != "bothbroken":
                        self.assertEqual((root / "slot2").read_bytes(), ("0123456789." + notice).encode())

    def test_notice_at_file_size_limit(self):
        for fd in (1, 2):
            for mode, notice in NOTICES.items():
                with self.subTest(fd=fd, mode=mode):
                    root = self.notice_case(mode, 7, f"limit{fd}", open_fails=True)
                    self.assertEqual((root / f"slot{fd}").stat().st_size, 4096)
                    manual = "" if mode == "check" else f"Open {URL}/ manually.\n"
                    self.assertEqual((root / f"slot{3 - fd}").read_bytes(), ("0123456789." + notice + manual).encode())
        tight = self.notice_case("reuse", 7, "limit-tight1")
        self.assertEqual((tight / "slot2").read_bytes()[4096 - 161:], NOTICES["reuse"].encode())

    def test_open_failure_with_closed_stderr_preserves_operation(self):
        for mask in (7, 3, 1):
            for mode in ("reuse", "start"):
                with self.subTest(mask=mask, mode=mode):
                    root = self.notice_case(mode, mask, "regular", open_fails=True)
                    if mask & 2:
                        output = root / ("slot2" if mask & 4 else "slot1")
                        self.assertIn(f"Open {URL}/ manually.", output.read_text())

    def test_invalid_configuration(self):
        for args, env, hint in [((), {"CHALKCUT_PORT": p}, "CHALKCUT_PORT") for p in
                                ("0", "65536", "1/abc", "08", "9999999999999999999999")] + [
                                (("--bogus",), {}, "--check"), (("--check", "x"), {}, "--check"),
                                ((), {"CHALKCUT_NO_OPEN": "maybe"}, "CHALKCUT_NO_OPEN"),
                                (("--check",), {"CHALKCUT_PORT": "80"}, "CHALKCUT_PORT")]:
            with self.subTest(args=args, env=env):
                result = self.invoke(*args, **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(hint, result.stderr)
        self.assertFalse(any((self.root / f).exists() for f in ("python", "probe")))

    def test_missing_prerequisites(self):
        fallback = self.app / ".venv/bin/python"
        fallback.parent.mkdir(parents=True)
        fallback.symlink_to(self.app / "operator python")
        result = self.invoke("--check", CHALKCUT_PYTHON="./missing")
        self.assertIn("CHALKCUT_PYTHON", result.stderr)
        self.assertNotEqual(result.returncode, 0)
        (self.bin / "ffprobe").unlink()
        result = self.invoke("--check")
        self.assertIn("ffprobe", result.stderr)
        self.assertNotEqual(result.returncode, 0)
        self.stub(self.bin / "ffprobe", 'echo "$*" >> "$LOG/ffprobe"')
        for tool in ("ffprobe", "ffmpeg", "curl"):
            path = self.bin / tool
            path.write_text("#!/bin/sh\nexit 0\n")
            path.chmod(0o644)
            result = self.invoke("--check")
            path.chmod(0o755)
            self.assertIn(tool, result.stderr); self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "python").exists())

    def test_existing_console_and_no_open(self):
        (self.root / "ready").touch()
        result = self.invoke()
        self.assertIn("already running", result.stdout)
        self.assertEqual((self.root / "open").read_text().splitlines(), [URL + "/"])
        self.assertEqual(self.invoke(CHALKCUT_NO_OPEN="1").returncode, 0)
        self.assertEqual((self.root / "open").read_text().splitlines(), [URL + "/"])
        self.assertFalse((self.root / "python").exists())
        probe = (self.root / "probe").read_text().splitlines()
        self.assertEqual(probe[0], "-q")
        self.assertEqual(probe[probe.index("--noproxy") + 1], "*")
        self.assertIn(URL + "/api/health", probe)

    def test_launch_and_stop_owned_child(self):
        with (self.root / "output").open("w+") as log:
            proc = subprocess.Popen([self.cmd], cwd=self.root, env=self.env | dict(CHALKCUT_NO_OPEN="1", ALLOW_SERVER="1"),
                                    stdout=log, stderr=log, start_new_session=True)
            try:
                for _ in range(150):
                    output = (self.root / "output").read_text()
                    if "Ctrl-C" in output or proc.poll() is not None:
                        break
                    time.sleep(.02)
                self.assertIn("Ctrl-C", output)
                self.assertIn("|-m studio.server --port 9371", (self.root / "python").read_text())
                proc.send_signal(signal.SIGINT)
                self.assertEqual(proc.wait(timeout=4), 0)
                self.assertTrue((self.root / "stopped").exists())
                with self.assertRaises(ProcessLookupError):
                    os.kill(int((self.root / "pid").read_text()), 0)
                self.assertFalse((self.root / "open").exists())
            finally:
                with suppress(ProcessLookupError):
                    os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=4)

    def test_explicit_orca_and_model_environment(self):
        self.stub(self.bin / "orca", 'printf "%s\\n" "$@" > "$LOG/orca"')
        (self.root / "ready").touch()
        self.invoke(CHALKCUT_ORCA_WORKTREE=str(self.app), ORCA_ENVIRONMENT="synthetic-paired", ORCA_PAIRING_CODE="secret")
        args = (self.root / "orca").read_text().splitlines()
        self.assertEqual(args[args.index("--environment") + 1], "local")
        self.assertIn("path:" + str(self.app), args)
        (self.root / "orca").unlink()
        (self.root / "open").unlink(missing_ok=True)
        self.assertEqual(self.invoke(CHALKCUT_ORCA_WORKTREE=str(self.app), CHALKCUT_NO_OPEN="1").returncode, 0)
        self.assertFalse((self.root / "orca").exists()); self.assertFalse((self.root / "open").exists())
        self.stub(self.bin / "orca", "exit 1")
        self.invoke(CHALKCUT_ORCA_WORKTREE=str(self.app))
        self.assertEqual((self.root / "open").read_text().splitlines()[-1], URL + "/")
        del self.env["CHALKCUT_PYTHON"]
        model_python = self.app / "my models/venv/bin/python"
        model_python.parent.mkdir(parents=True)
        model_python.symlink_to(self.app / "operator python")
        result = self.invoke("--check", CHALKCUT_MODEL_DIR="my models")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("|my models|", (self.root / "python").read_text())

    def startup_fixture(self):
        # Real launcher, library and HTTP; no camera, models or system browser.
        for tool in ("curl", "mktemp", "rm"):
            (self.bin / tool).unlink(missing_ok=True)
            (self.bin / tool).symlink_to(shutil.which(tool))
        self.stub(self.app / "operator python", 'exec "$FIXTURE_PY" "$@"')
        for mod in ("cv2", "numpy"):
            (self.root / (mod + ".py")).touch()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.env.update(CHALKCUT_PORT=str(self.port), PYTHONPATH=os.pathsep.join(
            (str(self.root), str(COMMAND.parent))))
        shutil.rmtree(self.app / "studio")
        self.library = self.root / "Movies" / "ChalkCut Field Console"
        subprocess.run([sys.executable, "-c", "from studio.library import Library; "
                        "import sys; Library(sys.argv[1]).close()", self.library],
                       cwd=self.root, env=self.env, check=True)

    def test_start_identifies_each_child(self):
        self.startup_fixture()
        ids = []
        for _ in range(2):
            (self.root / "open").unlink(missing_ok=True)
            proc = subprocess.Popen([self.cmd],
                                    cwd=self.root, env=self.env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True)
            try:
                for _ in range(120):
                    if (self.root / "open").exists() or proc.poll() is not None:
                        break
                    time.sleep(.025)
                self.assertIsNone(proc.poll(), "launcher must start a server")
                self.assertTrue((self.root / "open").exists(), "browser opens after startup")
                conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
                try:
                    conn.request("GET", "/api/launch-id")
                    reply = conn.getresponse()
                    self.assertEqual(reply.status, 200, "each start identifies its own response")
                    ids.append(json.load(reply))
                finally:
                    conn.close()
            finally:
                proc.terminate()
                proc.communicate(timeout=4)
        self.assertNotEqual(ids[0], ids[1], "restart must issue a fresh launch ID")

    def test_start_port_conflict_preserves_storage(self):
        self.startup_fixture()
        stage = self.library / ".work" / ("c" * 32)
        clip = self.library / "clips" / ("d" * 32)
        stage.mkdir()
        clip.mkdir()
        metadata = json.dumps(dict(id=clip.name, created=0))
        (clip / "clip.json").write_text(metadata)
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            result = self.invoke(CHALKCUT_PORT=str(occupied.getsockname()[1]))
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(stage.exists() and clip.exists(), "failed bind must not clean storage")
        self.assertEqual((clip / "clip.json").read_text(), metadata)
        self.assertFalse((self.root / "open").exists())

    def test_start_ready_child_requires_matching_responder(self):
        self.startup_fixture()
        self.stub(self.app / "operator python", """echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >&3
sleep .7; exit 9""")
        (self.bin / "curl").unlink()
        self.stub(self.bin / "curl", """[ -f "$LOG/probed" ] || { : > "$LOG/probed"; exit 1; }
case "$*" in
  */api/health) echo '{"service":"chalkcut-field-console"}';;
  *) echo '"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"';;
esac""")
        result = self.invoke()
        self.assertFalse((self.root / "open").exists(), "another responder must not open the browser")
        self.assertNotEqual(result.returncode, 0)

    def reopen_fixture(self):
        self.startup_fixture()
        shutil.rmtree(self.root / "Movies")
        self.library = self.root / "disk one" / "Field library"
        subprocess.run([sys.executable, "-c", "from studio.library import Library; "
                        "import sys; Library(sys.argv[1]).close()", self.library],
                       cwd=self.root, env=self.env, check=True)

    def test_reopen_serves_selected_library(self):
        self.reopen_fixture()
        cid = "b" * 32
        clip = self.library / "clips" / cid
        clip.mkdir()
        (clip / "clip.json").write_text(json.dumps(dict(id=cid, created=time.time())))
        ids = []
        for _ in range(2):
            (self.root / "open").unlink(missing_ok=True)
            proc = subprocess.Popen([self.cmd, "--library", self.library.relative_to(self.root)],
                                    cwd=self.root, env=self.env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True)
            try:
                for _ in range(120):
                    if (self.root / "open").exists() or proc.poll() is not None:
                        break
                    time.sleep(.025)
                self.assertIsNone(proc.poll(), "explicit reopen must start its own server")
                self.assertTrue((self.root / "open").exists(), "browser opens after startup")
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/status", timeout=2) as r:
                    status = json.load(r)
                    self.assertTrue(self.library.samefile(status["models"]["storage"]))
                    self.assertEqual([c["id"] for c in status["clips"]], [cid])
                conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
                try:
                    conn.request("GET", "/api/launch-id")
                    reply = conn.getresponse()
                    self.assertEqual(reply.status, 200, "each reopen identifies its own response")
                    ids.append(json.load(reply))
                finally:
                    conn.close()
                self.assertFalse((self.root / "Movies").exists())
            finally:
                proc.terminate()
                proc.communicate(timeout=4)
        self.assertNotEqual(ids[0], ids[1], "restart must issue a fresh launch ID")

    def test_reopen_refuses_unavailable_or_wrong_layout(self):
        self.reopen_fixture()
        missing = self.library.with_name("detached")
        plain = self.library.with_name("ordinary")
        plain.mkdir()
        mode = plain.stat().st_mode
        outside = plain / ("a" * 32)
        outside.mkdir()
        (self.library / ".work").rmdir()
        (self.library / ".work").symlink_to(plain, target_is_directory=True)
        for target in (missing, plain, self.library):
            with self.subTest(target=target):
                result = self.invoke("--library", str(target))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("existing Field Console library", result.stderr)
                self.assertFalse((self.root / "open").exists())
        self.assertFalse(missing.exists())
        self.assertEqual(plain.stat().st_mode, mode)
        self.assertEqual(list(plain.iterdir()), [outside])
        self.assertFalse((self.root / "Movies").exists())

    def test_reopen_preserves_other_library_owner(self):
        self.reopen_fixture()
        with (self.library / ".owner.lock").open() as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            stage = self.library / ".work" / ("a" * 32)
            stage.mkdir()
            result = self.invoke("--library", str(self.library))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Another Field Console", result.stderr)
            self.assertTrue(stage.is_dir())
            self.assertFalse((self.root / "open").exists())

    def test_reopen_refuses_existing_console(self):
        (self.root / "ready").touch()
        result = self.invoke("--library", str(self.root))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("stop the existing server", result.stderr)
        self.assertFalse(any((self.root / f).exists() for f in ("python", "open")))

    def test_reopen_cannot_open_another_server_during_start(self):
        self.reopen_fixture()
        self.stub(self.app / "operator python", "sleep .5; exit 9")
        (self.bin / "curl").unlink()
        self.stub(self.bin / "curl", """[ -f "$LOG/probed" ] || { : > "$LOG/probed"; exit 1; }
printf '{"service":"chalkcut-field-console"}'""")
        result = self.invoke("--library", str(self.library))
        self.assertIn("Server failed to start", result.stderr)
        self.assertFalse((self.root / "open").exists())

    def test_reopen_port_conflict_preserves_storage(self):
        self.reopen_fixture()
        stage = self.library / ".work" / ("c" * 32)
        clip = self.library / "clips" / ("d" * 32)
        stage.mkdir()
        clip.mkdir()
        metadata = json.dumps(dict(id=clip.name, created=0))
        (clip / "clip.json").write_text(metadata)
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            result = self.invoke("--library", str(self.library),
                                 CHALKCUT_PORT=str(occupied.getsockname()[1]))
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(stage.exists() and clip.exists(), "failed bind must not clean storage")
        self.assertEqual((clip / "clip.json").read_text(), metadata)
        self.assertFalse((self.root / "open").exists())

    def test_reopen_ready_child_requires_matching_responder(self):
        self.reopen_fixture()
        self.stub(self.app / "operator python", """echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >&3
sleep .7; exit 9""")
        (self.bin / "curl").unlink()
        self.stub(self.bin / "curl", """[ -f "$LOG/probed" ] || { : > "$LOG/probed"; exit 1; }
case "$*" in
  */api/health) echo '{"service":"chalkcut-field-console"}';;
  *) echo '"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"';;
esac""")
        result = self.invoke("--library", str(self.library))
        self.assertFalse((self.root / "open").exists(), "another responder must not open the browser")
        self.assertNotEqual(result.returncode, 0)

    def test_failed_probe_cannot_reuse_port(self):
        self.stub(self.bin / "curl", """echo '{"service":"chalkcut-field-console"}'; exit 22""")
        self.stub(self.app / "operator python", "exit 3")
        result = self.invoke()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "open").exists())
