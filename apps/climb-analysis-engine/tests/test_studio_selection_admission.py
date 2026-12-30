"""Single-process admission checks with synthetic sources, no devices or models."""
import gc
import os
import sys
import unittest
import weakref
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

from field_service_checks import Source, WAIT, Writer


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("CHALKCUT_INPUT_RELEASE", None)
        self.enterContext(patch.dict(sys.modules))
        for key in list(sys.modules):
            if key == "studio" or key.startswith("studio."):
                del sys.modules[key]
        sys.modules.update(cv2=SimpleNamespace(), numpy=SimpleNamespace())
        from studio import library, service
        from studio.input_release import InputSource
        self.service, self.source_type = service, InputSource
        self.enterContext(patch.object(service, "DiagnosticVideo", Writer))
        self.enterContext(patch.object(service, "encode_preview", lambda frame: (frame, frame)))
        self.lib = library.Library(self.enterContext(TemporaryDirectory()))
        self.addCleanup(self.lib.close)
        self.active = self.source("A")
        self.admits = 0
        self.created = []
        self.file = Mock(side_effect=RuntimeError("synthetic file"))
        self.camera = Mock(side_effect=RuntimeError("synthetic camera"))
        self.enterContext(patch.object(service.shutil, "disk_usage", return_value=SimpleNamespace(free=10**10)))

    def source(self, tag):
        def create():
            self.created.append(tag)
            return SimpleNamespace(step=lambda frame, t: (tag.encode(), {"t": t}))
        return self.source_type(create, lambda ids: ids == [ord(tag)-65], (ord(tag)-64)/2)

    def admit(self):
        self.admits += 1
        return self.active

    def studio(self, **kw):
        studio = self.service.Studio(self.lib, admit_input=self.admit,
                                     file_factory=self.file, camera_factory=self.camera, **kw)
        self.addCleanup(studio.close)
        return studio

    def test_reserved_jobs_keep_their_source_through_upload_and_dequeue(self):
        studio = self.studio()
        source = Source(b"synthetic")
        source.stamped_frames = Mock(wraps=source.stamped_frames)
        self.file.side_effect = lambda _: source

        def reserve(name):
            jid, path, stream = studio.begin_upload(name)
            stream.close()
            return jid, path
        a = reserve("A.mov")
        self.active = self.source("B")
        b = reserve("B.mov")
        self.active = self.source("C")
        self.assertEqual((self.admits, self.created), (2, []))
        self.assertEqual(len(studio.snapshot()["imports"]), 2)
        # Submit in reverse order; a single process-wide cached source is insufficient.
        studio.submit_import(*b)
        studio.submit_import(*a)
        studio._inbox.put(None)
        studio._importer.join(WAIT)
        self.assertEqual((self.admits, self.created), (2, ["B", "A"]))
        self.assertEqual(self.file.call_count, 2)
        gaps = [call.kwargs["max_gap_us"] for call in source.stamped_frames.call_args_list]
        self.assertEqual(gaps, [1_000_000, 500_000])
        posters = {r["name"]: self.lib.asset(r["id"], "poster.jpg").read_bytes()
                   for r in self.lib.catalog()}
        self.assertEqual(posters, {"A.mov": b"A", "B.mov": b"B"})
        self.assertFalse(any(path.exists() for _, path in (a, b)))

    def test_live_validates_and_creates_the_same_admission(self):
        studio = self.studio()
        camera = Source(b"synthetic", live=True)
        self.camera.side_effect = None
        self.camera.return_value = camera
        self.active = self.source_type(self.active.create,
                                       lambda ids: self.switch_and_check(ids), .5)
        studio.start_live("fake", 0, False, [0])
        try:
            self.assertTrue(camera.idle.wait(WAIT), studio.live["detail"])
            self.assertEqual(studio.preview(), b"A")
            with self.assertRaises(RuntimeError):
                studio.start_live("duplicate", 0, False, [1])
        finally:
            studio.stop_live()
            studio._live_thread.join(WAIT)
        self.assertEqual((self.admits, self.created), (1, ["A"]))
        self.camera.assert_called_once()
        with self.assertRaises(ValueError):
            studio.start_live("fake", 0, False, [0])
        self.assertEqual(studio.live["session"], 1)

    def switch_and_check(self, ids):
        self.active = self.source("B")
        return ids == [0]

    def test_rejected_and_failed_requests_do_not_open_or_fall_back(self):
        studio = self.studio()
        self.active = self.source_type(Mock(side_effect=ValueError("expired")), lambda ids: True, .5)
        jid, path, stream = studio.begin_upload("A.mov")
        stream.close()
        studio.submit_import(jid, path)
        studio._inbox.put(None)
        studio._importer.join(WAIT)
        studio.start_live("fake", 0, False, [])
        studio._live_thread.join(WAIT)
        self.assertEqual(studio.live["detail"], "expired")
        self.assertEqual(studio.snapshot()["imports"][0]["detail"], "expired")
        self.file.assert_not_called()
        self.camera.assert_not_called()
        self.assertEqual(list(self.lib.scratch.iterdir()), [])
        self.assertEqual(self.lib.catalog(), [])
        studio.shutdown_request.set()
        with self.assertRaises(RuntimeError):
            studio.start_live("fake", 0, False, [])
        with self.assertRaises(RuntimeError):
            studio.reserve_import("A.mov")
        self.assertEqual(self.admits, 2)

    def test_abort_and_close_release_unsubmitted_sources(self):
        studio = self.studio()
        first = weakref.ref(self.active)
        jid, path, stream = studio.begin_upload("A.mov")
        stream.close()
        self.active = self.source("B")
        second = weakref.ref(self.active)
        studio.reserve_import("B.mov")
        self.active = None
        studio.abort_upload(jid, "cancelled")
        gc.collect()
        self.assertIsNone(first())
        self.assertIsNotNone(second())
        self.assertFalse(path.exists())
        self.doCleanups()
        self.assertIsNone(second())

    def test_failed_admission_and_staging_leave_no_usable_reservation(self):
        studio = self.studio()
        source_ref = weakref.ref(self.active)
        with patch.object(self.lib, "staging", side_effect=OSError):
            with self.assertRaises(ValueError):
                studio.begin_upload("A.mov")
        self.active = None
        self.assertIsNone(source_ref())
        self.assertEqual(studio.snapshot()["imports"][0]["status"], "error")
        with patch.object(studio, "_admit_input", side_effect=ValueError("expired")):
            with self.assertRaisesRegex(ValueError, "expired"):
                studio.begin_upload("A.mov")
            with self.assertRaisesRegex(ValueError, "expired"):
                studio.start_live("fake", 0, False, [])
        self.assertEqual(len(studio.snapshot()["imports"]), 1)
        self.assertEqual(studio.live["session"], 0)
        self.assertEqual(list(self.lib.scratch.iterdir()), [])

    def test_changed_library_releases_the_reservation(self):
        studio = self.studio()
        ref = weakref.ref(self.active)
        with patch.object(self.lib, "staging", side_effect=RuntimeError("library changed")):
            with self.assertRaisesRegex(RuntimeError, "library changed"):
                studio.begin_upload("A.mov")
        self.active = None
        self.assertIsNone(ref())
        self.assertEqual(studio.snapshot()["imports"][0]["status"], "error")

    def test_conflicting_configuration_fails_before_startup(self):
        with self.assertRaisesRegex(ValueError, "engine_factory"):
            self.studio(engine_factory=lambda: None)
        os.environ["CHALKCUT_INPUT_RELEASE"] = ""
        with self.assertRaisesRegex(ValueError, "CHALKCUT_INPUT_RELEASE"):
            self.studio()
