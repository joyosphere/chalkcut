import base64
import csv
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile


HELPER = Path(__file__).resolve().parents[1] / "tools" / "pack_native_wheel.py"
TAG = "cp312-cp312-linux_aarch64"
SUFFIX = ".cpython-312-aarch64-linux-gnu.so"
# Synthetic ELF64 little-endian ET_DYN / EM_AARCH64 header, not importable.
PAYLOAD = b"\x7fELF\x02\x01\x01" + bytes(9) + b"\x03\x00\xb7\x00" + bytes(44)


class PackWheelTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.binary = self.root / ("_fixture" + SUFFIX)
        self.binary.write_bytes(PAYLOAD)

    def pack(self, *, digest=None, module="sample._fixture", tag=TAG, name="fixture-probe", version="0.1"):
        return subprocess.run(
            [sys.executable, "-IB", str(HELPER), str(self.binary), str(self.root),
             "--module", module, "--name", name, "--version", version,
             "--tag", tag, "--sha256", digest or hashlib.sha256(PAYLOAD).hexdigest()],
            capture_output=True, text=True, cwd=self.root,
        )

    def test_preserves_bytes_and_wheel_identity(self):
        result = self.pack()
        self.assertEqual(result.returncode, 0, result.stderr)
        wheel = self.root / f"fixture_probe-0.1-{TAG}.whl"
        self.assertTrue(wheel.is_file(), "no wheel for the requested identity")
        self.assertIn(hashlib.sha256(wheel.read_bytes()).hexdigest(), result.stdout)
        info = "fixture_probe-0.1.dist-info/"
        member = "sample/" + self.binary.name
        with zipfile.ZipFile(wheel) as archive:
            self.assertCountEqual(archive.namelist(), [member, *(info + f for f in ("METADATA", "WHEEL", "RECORD"))])
            self.assertEqual(archive.read(member), PAYLOAD)
            self.assertIn("Name: fixture-probe\nVersion: 0.1\n", archive.read(info + "METADATA").decode())
            self.assertIn("Root-Is-Purelib: false\nTag: " + TAG, archive.read(info + "WHEEL").decode())
            rows = list(csv.reader(io.StringIO(archive.read(info + "RECORD").decode())))
            self.assertCountEqual([r[0] for r in rows], archive.namelist())
            for name, digest, size in rows:
                if name == info + "RECORD":
                    self.assertEqual((digest, size), ("", ""))
                else:
                    data = archive.read(name)
                    expected = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
                    self.assertEqual((digest, size), ("sha256=" + expected, str(len(data))))

    def rejected(self, reason, **options):
        result = self.pack(**options)
        self.assertNotEqual(result.returncode, 0, "accepted " + reason)
        self.assertIn(reason, result.stderr)
        self.assertEqual(list(self.root.glob("*.whl")), [])

    def test_rejects_wrong_hash(self):
        self.rejected("SHA-256", digest="0" * 64)

    def test_rejects_other_abi_or_module(self):
        for options in ({"tag": TAG.replace("312", "314")}, {"module": "sample._other"}):
            with self.subTest(options=options):
                self.rejected("extension filename", **options)

    def test_rejects_invalid_identity(self):
        for options in ({"name": ".bad"}, {"version": "0+bad/extra"}, {"module": "../_fixture"}, {"tag": "cp312-abi3-linux_aarch64"},
                        {"tag": "cp312-cp314-linux_aarch64"}, {"tag": TAG.replace("aarch64", "x86_64")}):
            with self.subTest(options=options):
                self.rejected("wheel identity", **options)

    def test_rejects_wrong_architecture(self):
        other = PAYLOAD[:18] + b"\x3e\x00" + PAYLOAD[20:]
        self.binary.write_bytes(other)
        self.rejected("binary header", digest=hashlib.sha256(other).hexdigest())

    def test_does_not_replace_existing_wheel(self):
        wheel = self.root / f"fixture_probe-0.1-{TAG}.whl"
        wheel.write_bytes(b"already verified")
        result = self.pack()
        self.assertNotEqual(result.returncode, 0, "overwrote existing wheel")
        self.assertEqual(wheel.read_bytes(), b"already verified")
