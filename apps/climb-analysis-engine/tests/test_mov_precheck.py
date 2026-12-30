"""Offline evidence only: compile a reference, then copy its bytes into an installation."""
from contextlib import ExitStack
from hashlib import sha256
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import unittest
from unittest.mock import patch

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
from studio import _mov_precheck as precheck


class PrecheckTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        reference = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        subprocess.run([sys.executable, "-IB", ENGINE / "tools/build_native_owner.py", reference],
                       check=True)
        cls.reference = reference / ("_native_owner" + sysconfig.get_config_var("EXT_SUFFIX"))
        cls.ext_pin = sha256(cls.reference.read_bytes()).hexdigest()

    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = self.tmp / "install"
        self.root.mkdir()
        self.decoder = self.root / "ffmpeg"
        self.decoder.write_bytes(b"synthetic FFmpeg\n")
        self.decoder.chmod(0o755)
        self.ext = self.root / self.reference.name
        shutil.copyfile(self.reference, self.ext)
        self.record = dict(revision="12" * 20, os=sys.platform, cpu=os.uname().machine,
                           abi=sysconfig.get_config_var("SOABI"), root=self.root,
                           decoder=self.decoder, extension=self.ext,
                           decoder_sha256=sha256(b"synthetic FFmpeg\n").hexdigest(),
                           extension_sha256=self.ext_pin)

    def check(self, **changes):
        record = precheck.Release(**(self.record | changes))
        with ExitStack() as stack:
            for api in ("subprocess.Popen", "os.posix_spawn",
                        "socket.socket", "threading.Thread.start"):
                # Resolve patch targets before forbidding imports.
                stack.enter_context(patch(api, side_effect=AssertionError(api)))
            stack.enter_context(patch("builtins.__import__", side_effect=AssertionError("import")))
            return precheck.matches(record)

    def test_both_match_without_lookup_or_activation(self):
        (self.tmp / "_native_owner.py").write_text("raise AssertionError('shadow')\n")
        (self.tmp / "ffmpeg").write_bytes(b"wrong")
        with patch.dict(os.environ, {"PATH": str(self.tmp), "PYTHONPATH": str(self.tmp)}), \
             patch.object(sys, "path", [str(self.tmp), *sys.path]):
            self.assertIs(self.check(), True)

    def test_decoder_byte_replacement(self):
        with self.decoder.open("r+b") as f:
            f.write(b"X")
        (self.root / "SHA256SUMS").write_text(sha256(self.decoder.read_bytes()).hexdigest())
        self.assertIs(self.check(), False)

    def test_extension_byte_replacement(self):
        with self.ext.open("r+b") as f:
            f.write(b"X")
        self.assertIs(self.check(), False)

    def test_record_must_bind_host_source_name_and_location(self):
        wrong = self.root / "_native_owner.so"
        shutil.copyfile(self.ext, wrong)
        for field, value in (("os", "other"), ("cpu", "other"), ("abi", "other"),
                             ("revision", ""), ("extension", wrong), ("root", Path(".")),
                             ("decoder", Path("ffmpeg")), ("extension", self.reference),
                             ("decoder_sha256", ""), ("extension_sha256", "bad")):
            with self.subTest(field=field, value=value):
                self.assertIs(self.check(**{field: value}), False)

    def test_file_type_access_and_missing(self):
        for path in (self.decoder, self.ext):
            mode = path.stat().st_mode
            for permissions in ([0, 0o644] if path == self.decoder else [0]):
                with self.subTest(path=path.name, permissions=permissions):
                    path.chmod(permissions)
                    self.assertIs(self.check(), False)
            path.chmod(mode)
            backup = self.tmp / path.name
            path.rename(backup)
            for kind in ("missing", "directory", "fifo", "symlink"):
                with self.subTest(path=path.name, kind=kind):
                    if kind == "directory":
                        path.mkdir()
                    elif kind == "fifo":
                        os.mkfifo(path)
                    elif kind == "symlink":
                        path.symlink_to(backup)
                    self.assertIs(self.check(), False)
                if path.is_dir():
                    path.rmdir()
                elif path.exists():
                    path.unlink()
            backup.rename(path)

    def test_parent_link_and_dotdot_escape(self):
        outside = self.tmp / "bin"
        outside.mkdir()
        self.decoder.rename(outside / "ffmpeg")
        (self.root / "bin").symlink_to(outside)
        for path in (self.root / "bin/ffmpeg", self.root / "../bin/ffmpeg"):
            with self.subTest(path=path):
                self.assertIs(self.check(decoder=path), False)

    def test_execute_permission_must_describe_the_hashed_file(self):
        # Model distinct metadata for the read handle; no filesystem replacement.
        original = os.fstat
        calls = []

        def different_identity(fd):
            calls.append(fd)
            if len(calls) != 1:
                return original(fd)
            fields = list(original(fd))
            fields[1] += 1  # st_ino
            return os.stat_result(fields)

        with patch("os.fstat", side_effect=different_identity):
            self.assertIs(self.check(), False)
