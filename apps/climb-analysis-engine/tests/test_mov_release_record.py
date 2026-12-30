"""Only synthetic record bytes; the reference pin is not supplied by the candidate."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio._mov_release_record import matches


RAW = b'''{
 "version":1, "release_id":"demo-01", "dependency_manifest_id":"deps-01",
 "revision":"1111111111111111111111111111111111111111",
 "os":"darwin", "cpu":"arm64", "abi":"cpython-312-darwin",
 "root":"/demo/01", "decoder":"/demo/01/bin/ffmpeg", "extension":"/demo/01/lib/_native_owner.so",
 "wheel_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
 "extension_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
 "decoder_sha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
}'''
PIN = "918b01b414a80873c367da668bdccb850f4971c68916c991abcb9efa001a51bd"
TARGET = ("darwin", "arm64", "cpython-312-darwin")
REV = "1" * 40


def check(raw=RAW, pin=PIN, target=TARGET, revision=REV):
    return matches(raw, expected_digest=pin, expected_target=target, expected_revision=revision)


class ReleaseRecordTests(unittest.TestCase):
    def test_candidate_rehash_cannot_replace_reference(self):
        changed = RAW.replace(b"b" * 64, b"d" * 64)
        candidate_checksum = sha256(changed).hexdigest()
        self.assertNotEqual(candidate_checksum, PIN)
        self.assertIs(check(changed), False)
        self.assertIs(check(RAW + b"\n"), False)

    def test_approved_bytes(self):
        self.assertIs(check(), True)

    def test_independent_target_and_revision(self):
        for i, other in enumerate(("linux", "x86_64", "cpython-314-darwin")):
            with self.subTest(other=other):
                self.assertIs(check(target=TARGET[:i] + (other,) + TARGET[i+1:]), False)
        self.assertIs(check(revision="2" * 40), False)

    def reject_even_if_pinned(self, raw):
        self.assertIs(check(raw, pin=sha256(raw).hexdigest()), False)

    def test_exact_fields(self):
        record = json.loads(RAW)
        for key in record:
            with self.subTest(key=key):
                self.reject_even_if_pinned(json.dumps({k: v for k, v in record.items()
                                                       if k != key}).encode())
                pair = json.dumps(key) + ":" + json.dumps(record[key])
                self.reject_even_if_pinned(RAW[:-1] + b"," + pair.encode() + b"}")
        self.reject_even_if_pinned(RAW[:-1] + b',"extra":1}')

    def test_field_values(self):
        record = json.loads(RAW)
        for key, bad in (
            ("version", True), ("version", 2), ("version", 1.0), ("release_id", ""),
            ("dependency_manifest_id", " "), ("decoder_sha256", "X" * 64),
            ("wheel_sha256", "a" * 63), ("extension_sha256", 10),
            ("root", "relative"), ("root", "/"), ("decoder", "/demo/010/bin/ffmpeg"),
            ("extension", "/demo/01/../lib/ext"), ("decoder", "/demo/01"),
            ("decoder", "/demo/01/bin/ff\0mpeg"), ("extension", record["decoder"]),
        ):
            with self.subTest(key=key, bad=bad):
                self.reject_even_if_pinned(json.dumps(record | {key: bad}).encode())

    def test_bad_reference_cannot_legitimize_invalid_identity(self):
        for key, bad in (("revision", "short"), ("os", ""), ("cpu", None), ("abi", " ")):
            record = json.loads(RAW) | {key: bad}
            raw = json.dumps(record).encode()
            with self.subTest(key=key):
                target = tuple(record[k] for k in ("os", "cpu", "abi"))
                self.assertIs(check(raw, sha256(raw).hexdigest(), target, record["revision"]), False)

    def test_invalid_serialization(self):
        for raw in (b'[]', b'{}!', b'\xff', b'[' * 2000 + b']' * 2000):
            with self.subTest(prefix=raw[:4]):
                self.reject_even_if_pinned(raw)

    def test_install_file_paths_cannot_contain_each_other(self):
        for decoder, extension, accepted in (
            ("bin/decoder", "bin/decoder/lib/owner.so", False),
            ("lib/owner.so/bin/decoder", "lib/owner.so", False),
            ("bin/decoder", "bin/owner.so", True),
            ("bin/decoder", "bin/decoder.so", True),
        ):
            with self.subTest(decoder=decoder, extension=extension):
                record = json.loads(RAW)
                record.update(decoder=f"/demo/01/{decoder}", extension=f"/demo/01/{extension}")
                raw = json.dumps(record).encode()
                self.assertIs(check(raw, pin=sha256(raw).hexdigest()), accepted)
