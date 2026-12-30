"""Synthetic byte comparisons; neither fixture is a loadable or runnable program."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
import sysconfig
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio import _mov_record_install


class RecordInstallTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.decoder = root / "ffmpeg"
        self.extension = root / ("_native_owner" + sysconfig.get_config_var("EXT_SUFFIX"))
        self.target = (sys.platform, os.uname().machine, sysconfig.get_config_var("SOABI"))
        self.record = dict(version=1, release_id="A", dependency_manifest_id="deps-A",
                           revision="1" * 40, os=self.target[0], cpu=self.target[1],
                           abi=self.target[2], root=str(root), decoder=str(self.decoder),
                           extension=str(self.extension), wheel_sha256="2" * 64,
                           decoder_sha256=sha256(b"decoder A").hexdigest(),
                           extension_sha256=sha256(b"extension A").hexdigest())
        self.decoder.write_bytes(b"decoder A")
        self.decoder.chmod(0o755)
        self.extension.write_bytes(b"extension A")

    def check(self, record, **changes):
        raw = json.dumps(record).encode()
        pins = dict(expected_digest=sha256(raw).hexdigest(), expected_target=self.target,
                    expected_revision="1" * 40)
        with ExitStack() as stack:
            for api in ("_imp.create_dynamic", "subprocess.Popen", "os.posix_spawn"):
                stack.enter_context(patch(api, side_effect=AssertionError(api)))
            return _mov_record_install.matches(raw, **(pins | changes))

    def test_matching_install(self):
        self.assertIs(self.check(self.record), True)

    def test_rejected_record_never_checks_install(self):
        for record, changes in ((self.record, {"expected_digest": "0" * 64}),
                                (self.record, {"expected_target": ("other",) * 3}),
                                (self.record, {"expected_revision": "3" * 40}),
                                (self.record | {"version": False}, {})):
            with self.subTest(changes=changes, version=record["version"]):
                with patch("os.open", side_effect=AssertionError("opened install")), \
                     patch("os.stat", side_effect=AssertionError("inspected install")):
                    result = self.check(record, **changes)
                self.assertIs(result, False)

    def test_valid_record_a_rejects_install_b(self):
        for field, path in (("decoder_sha256", self.decoder),
                            ("extension_sha256", self.extension)):
            with self.subTest(field=field):
                original = path.read_bytes()
                path.write_bytes(b"generation B")
                record_b = self.record | {field: sha256(b"generation B").hexdigest()}
                try:
                    self.assertIs(self.check(record_b), True)
                    self.assertIs(self.check(self.record), False)
                finally:
                    path.write_bytes(original)
