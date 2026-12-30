"""Offline contract only. No extension loading, child process or OS protection."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_mov_record_install as install_fixture
from studio._mov_approved_session import approved_session


class ApprovedSessionTests(unittest.TestCase):
    def setUp(self):
        install_fixture.RecordInstallTests.setUp(self)
        self.raw = json.dumps(self.record).encode()
        self.trace = Mock()
        self.owner = object()
        self.trace.load.return_value = self.owner
        self.trace.acquire.return_value = self.trace.release
        self.config = dict(expected_digest=sha256(self.raw).hexdigest(), expected_target=self.target,
                           expected_revision=self.record["revision"], acquire=self.trace.acquire,
                           consumer=self.trace)

    def session(self, **changes):
        return approved_session(self.raw, **(self.config | changes))

    def test_only_approved_pair_across_spawns_and_reap_before_release(self):
        from unittest.mock import call
        with self.session() as spawn:
            spawn(mov="first", display=(2, 2))
            spawn(mov="next", display=(4, 4))
        self.assertEqual(self.trace.mock_calls, [
            call.acquire(self.decoder.parent), call.load(self.extension),
            call.spawn(self.owner, self.decoder, "first", (2, 2)),
            call.spawn(self.owner, self.decoder, "next", (4, 4)),
            call.reap(self.owner), call.release()])
        with self.assertRaises(RuntimeError):
            spawn(mov="late", display=(2, 2))
        self.assertEqual(self.trace.spawn.call_count, 2)

    def test_pin_and_install_rejections_never_consume(self):
        for changes, bad_file in [({"expected_digest": "0"*64}, None),
                                  ({"expected_target": ("other",)*3}, None),
                                  ({"expected_revision": "3"*40}, None),
                                  ({}, self.extension), ({}, self.decoder)]:
            with self.subTest(changes=changes, file=bad_file):
                self.trace.reset_mock()
                if bad_file:
                    original = bad_file.read_bytes()
                    bad_file.write_bytes(b"unapproved")
                try:
                    with self.assertRaises(ValueError), self.session(**changes) as spawn:
                        spawn(mov="first", display=None)
                finally:
                    if bad_file:
                        bad_file.write_bytes(original)
                self.trace.load.assert_not_called()
                self.trace.spawn.assert_not_called()
                self.assertEqual(self.trace.release.call_count, int(bad_file is not None))

    def test_missing_or_denied_protection_never_consumes(self):
        del self.config["acquire"]
        with self.assertRaises(TypeError), self.session():
            self.fail("missing protection accepted")
        self.trace.acquire.return_value = None
        with self.assertRaises(PermissionError), self.session(acquire=self.trace.acquire):
            self.fail("denied protection accepted")
        self.trace.load.assert_not_called()
        self.trace.spawn.assert_not_called()

    def test_loader_failure_releases_without_spawning(self):
        self.trace.load.side_effect = LookupError("not loaded")
        with self.assertRaises(LookupError), self.session():
            self.fail("failed loader yielded a session")
        self.trace.spawn.assert_not_called()
        self.trace.release.assert_called_once_with()

    def test_spawn_failure_still_reaps(self):
        self.trace.spawn.side_effect = OSError("synthetic failure")
        with self.assertRaises(OSError), self.session() as spawn:
            spawn(mov="first", display=None)
        self.trace.reap.assert_called_once_with(self.owner)
        self.trace.release.assert_called_once_with()

    def test_reap_failure_retains_protection_and_invalidates_handle(self):
        self.trace.reap.side_effect = TimeoutError("still owned")
        with self.assertRaises(TimeoutError), self.session() as spawn:
            spawn(mov="first", display=None)
        self.trace.release.assert_not_called()
        with self.assertRaises(RuntimeError):
            spawn(mov="late", display=None)
        self.trace.spawn.assert_called_once()

    def test_compares_protected_install_not_pre_acquisition_bytes(self):
        def acquire(root):
            self.extension.write_bytes(b"different at acquisition")
            return self.trace.release

        with self.assertRaises(ValueError), self.session(acquire=acquire):
            self.fail("install not checked under protection")
        self.trace.load.assert_not_called()
        self.trace.spawn.assert_not_called()

    def test_no_owner_or_executable_override(self):
        with self.session() as spawn:
            for override in ({"owner": object()}, {"executable": "/other"}):
                with self.subTest(override=override), self.assertRaises(TypeError):
                    spawn(mov="first", display=None, **override)
        self.trace.spawn.assert_not_called()

    def test_empty_loader_result_cannot_spawn(self):
        self.trace.load.return_value = None
        with self.assertRaises(ValueError), self.session():
            self.fail("missing owner accepted")
        self.trace.spawn.assert_not_called()
        self.trace.release.assert_called_once_with()
