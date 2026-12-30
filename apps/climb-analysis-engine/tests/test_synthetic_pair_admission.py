"""Exercise only trusted fictional pins, byte frames, and temporary sibling roots."""
import os
import sys
import tempfile
import unittest
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from threading import Barrier, Event, Thread, current_thread
from types import SimpleNamespace
from unittest.mock import Mock, patch

from field_service_checks import Source, WAIT


class PairTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("CHALKCUT_INPUT_RELEASE", None)
        self.enterContext(patch.dict(sys.modules))
        for key in list(sys.modules):
            if key.startswith("studio.") or key in ("studio", "engine_lab.synthetic_pair",
                                                    "engine_lab._synthetic_lifetime",
                                                    "engine_lab.manual_selection"):
                del sys.modules[key]
        sys.modules.update(cv2=SimpleNamespace(), numpy=SimpleNamespace(zeros=lambda *a, **k: b"", uint8=int))
        from engine_lab.synthetic_pair import SyntheticPair, PairBusy, PairClosed
        from studio import service
        from studio.input_release import InputSource
        self.make, self.busy, self.closed = SyntheticPair, PairBusy, PairClosed
        self.enterContext(patch.object(service, "encode_preview", lambda f: (f, f)))
        self.enterContext(patch.object(service.shutil, "disk_usage", return_value=SimpleNamespace(free=10**10)))
        self.valid = Mock(side_effect=lambda ids: ids == [1])
        self.steps = {}
        def release(pin):
            def step(frame, t):
                if pin in self.steps:
                    self.steps[pin]()
                cut = dict(start=0., takeoff=0., end=3.) if t == 3.3 else None
                return frame, dict(t=t, marker=1, person=True, ambiguous=False, marker_conflict=False,
                                   track_conflict=False, cut=cut)
            return InputSource(lambda: SimpleNamespace(input_sha256=sha256(pin.encode()).hexdigest(),
                                                       step=step), self.valid, 1.)
        self.enterContext(patch("studio.input_release.select_release", release))
        self.parent = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.field, self.lab = self.parent / "field", self.parent / "lab"
        self.lab.mkdir()
        from test_field_selection_contract import correction
        self.rev = correction(self.lab)
        self.source = Source(b"live", live=True)
        self.camera = Mock(return_value=self.source)
        self.file = Mock(side_effect=RuntimeError("synthetic import"))
        self.studios = []
        original = service.Studio
        def studio(*args, **kwargs):
            self.studios.append(original(*args, **kwargs))
            return self.studios[-1]
        self.enterContext(patch("engine_lab._synthetic_lifetime.Studio", side_effect=studio))
        self.pool = self.enterContext(ThreadPoolExecutor(max_workers=5))
        self.pair = self.pair_at(self.field, self.lab)
        self.studio = self.studios[0]
        for root in (self.field, self.lab):
            (root / "sentinel").write_bytes(root.name.encode())

    def pair_at(self, field, lab):
        return self.make("A", field, lab, parent=self.parent, scope=self.enterContext(ExitStack()),
                         camera_factory=self.camera, file_factory=self.file)

    def gate(self):
        entered, leave = Event(), Event()
        self.addCleanup(leave.set)
        def block(*args, **kw):
            entered.set()
            if not leave.wait(WAIT):
                raise AssertionError("fixture did not release worker")
        return entered, leave, block

    def start(self):
        self.pair.start_live("fixture", 0, False, [1])

    def compare(self):
        return self.pair.evaluate_revision("B", self.rev)

    def files(self):
        return {p.relative_to(self.parent): p.read_bytes() if p.is_file() else None
                for p in self.parent.rglob("*")}

    def refused(self, error, call):
        try:
            self.pool.submit(call).result(WAIT)
        except error:
            return
        except Exception as exc:
            self.fail(f"expected {error.__name__}, got {exc!r}")
        self.fail(f"{error.__name__} not raised")

    def test_live_guards_preparation_frames_and_pending(self):
        pending = self.compare()
        prep, handoff, block = self.gate()
        first, advance, pause = self.gate()
        def frames(stop):
            yield 0., b"first"
            pause()
            yield .1, b"next"
            self.source.idle.set()
            self.assertTrue(stop.wait(WAIT))
        self.source.frames = frames
        self.valid.side_effect = lambda ids: (block(), True)[1]
        started = self.pool.submit(self.start)
        self.assertTrue(prep.wait(WAIT))
        for release, observed in ((handoff, prep), (advance, first)):
            self.assertTrue(observed.wait(WAIT))
            before = self.files()
            with patch("engine_lab.manual_selection.TemporaryDirectory", side_effect=AssertionError("lab temp")), \
                 patch("engine_lab.manual_selection.DatasetRevision", side_effect=AssertionError("lab store")):
                for call in (lambda: self.pair.evaluate("B"), self.compare):
                    self.refused(self.busy, call)
            self.assertEqual(self.files(), before)
            release.set()
        started.result(WAIT)
        self.assertTrue(self.source.idle.wait(WAIT))
        self.assertEqual(self.studio.preview_packet()[:3], (b"next", 1, 2))
        self.pair.select(pending)

    def test_both_batches_preserve_winner_and_field_state(self):
        for pin, batch in (("A", lambda: self.pair.evaluate("B")), ("B", self.compare)):
            entered, leave, self.steps[pin] = self.gate()
            future = self.pool.submit(batch)
            self.assertTrue(entered.wait(WAIT))
            state = self.studio.snapshot(), self.studio.preview_packet(), self.files()
            for call in (self.start, self.compare, lambda: self.pair.evaluate("B")):
                self.refused(self.busy, call)
            self.valid.assert_not_called()
            self.camera.assert_not_called()
            self.assertEqual((self.studio.snapshot(), self.studio.preview_packet(), self.files()), state)
            leave.set()
            self.assertTrue(future.result(WAIT).history)
            del self.steps[pin]

    def test_simultaneous_entry(self):
        barrier = Barrier(2)
        entered, leave, block = self.gate()
        self.steps["A"] = block
        lost = Event()
        def attempt(call):
            barrier.wait(WAIT)
            try:
                call()
            except self.busy:
                lost.set()
                return False
            return True
        calls = [self.pool.submit(attempt, call) for call in (self.start, self.compare)]
        self.assertTrue(entered.wait(WAIT))
        self.assertTrue(lost.wait(WAIT), "loser must return before release")
        leave.set()
        self.assertEqual(sorted(f.result(WAIT) for f in calls), [False, True])

    def test_stop_and_close_cover_source_cleanup(self):
        entered, leave, self.source.close.side_effect = self.gate()
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.pair.stop_live()
        self.assertTrue(entered.wait(WAIT))
        self.refused(self.busy, self.compare)
        self.assert_close_waits(leave)

    def assert_close_waits(self, leave):
        # Observe the closer reaching a real wait/join, or returning without waiting.
        reached = Event()
        closer = None
        wait, join = Event.wait, Thread.join
        def observe_wait(event, timeout=None):
            if current_thread() is closer and not event.is_set():
                reached.set()
            return wait(event, timeout)
        def observe_join(thread, timeout=None):
            if current_thread() is closer and thread is self.studio._live_thread and thread.is_alive():
                reached.set()
            return join(thread, timeout)
        def close_pair():
            nonlocal closer
            closer = current_thread()
            try:
                self.pair.close()
                self.assertTrue(leave.is_set(), "close returned before winner release")
            finally:
                reached.set()
        with patch.object(Event, "wait", observe_wait), patch.object(Thread, "join", observe_join):
            close = self.pool.submit(close_pair)
            self.assertTrue(reached.wait(WAIT))
            self.refused(self.closed, self.compare)
            if close.done():
                close.result(WAIT)
            leave.set()
            close.result(WAIT)
        self.refused(self.closed, self.start)

    def test_close_waits_for_accepted_batch(self):
        entered, leave, self.steps["B"] = self.gate()
        result = self.pool.submit(self.compare)
        self.assertTrue(entered.wait(WAIT))
        self.assert_close_waits(leave)
        self.assertTrue(result.result(WAIT).history)

    def test_close_waits_for_start_handoff(self):
        entered, leave, block = self.gate()
        self.valid.side_effect = lambda ids: (block(), True)[1]
        start = self.pool.submit(self.start)
        self.assertTrue(entered.wait(WAIT))
        self.assert_close_waits(leave)
        start.result(WAIT)
        self.assertFalse(self.studio._live_thread.is_alive())

    def test_start_failures_restore_thread_and_keep_started_worker(self):
        self.start()
        self.pair.stop_live()
        old = self.studio._live_thread
        old.join(WAIT)
        with patch.object(old, "join", wraps=old.join) as settle:
            with self.assertRaises(ValueError):
                self.pair.start_live("fixture", 0, False, [99])
            settle.assert_called_once_with(0)
        with patch.object(Thread, "start", side_effect=RuntimeError("no thread")):
            with self.assertRaisesRegex(RuntimeError, "no thread"):
                self.start()
        self.assertIs(self.studio._live_thread, old)
        self.assertTrue(self.compare().history)
        start = Thread.start
        def late_error(thread):
            start(thread)
            raise RuntimeError("after start")
        with patch.object(Thread, "start", late_error):
            with self.assertRaisesRegex(RuntimeError, "after start"):
                self.start()
        self.assertIsNot(self.studio._live_thread, old)
        old.join(0)  # Settling the old session again cannot free the new worker.
        self.refused(self.busy, self.compare)
        self.pair.stop_live()
        self.studio._live_thread.join(WAIT)
        self.assertTrue(self.compare().history)

    def test_close_after_first_launch_failure(self):
        with patch.object(Thread, "start", side_effect=RuntimeError("cannot launch")):
            with self.assertRaisesRegex(RuntimeError, "cannot launch"):
                self.start()
        self.assertIsNone(self.studio._live_thread)
        self.pair.close()
        self.assertFalse(self.studio._importer.is_alive())

    def test_worker_errors_end_only_after_cleanup(self):
        for phase in ("engine", "frame", "close"):
            with self.subTest(phase=phase):
                entered, leave, pause = self.gate()
                def fail(*args):
                    pause()
                    raise RuntimeError(phase)
                if phase == "frame":
                    self.steps["A"] = fail
                if phase == "close":
                    self.source.close.side_effect = fail
                with patch.object(self.studio, "_admit_input", wraps=self.studio._admit_input) as admit:
                    if phase == "engine":
                        admit.return_value = SimpleNamespace(create=fail, valid_ids=self.valid)
                    self.start()
                    if phase == "close":
                        self.assertTrue(self.source.idle.wait(WAIT))
                        self.pair.stop_live()
                    self.assertTrue(entered.wait(WAIT))
                    self.refused(self.busy, lambda: self.pair.evaluate_revision("B", "f"*64))
                    leave.set()
                    self.studio._live_thread.join(WAIT)
                self.assertEqual(self.studio.live["detail"], phase)
                self.steps.clear()
                self.assertTrue(self.compare().history)

    def test_batch_and_close_errors(self):
        pending = self.compare()
        with self.assertRaises(FileNotFoundError):
            self.pair.evaluate_revision("B", "f"*64)
        with self.assertRaises(ValueError):
            self.pair.select(pending)
        self.start()
        stop = self.studio.stop_live
        def fail_stop():
            stop()
            raise RuntimeError("stop failed")
        with patch.object(self.studio, "stop_live", fail_stop):
            with self.assertRaisesRegex(RuntimeError, "stop failed"):
                self.pair.close()
        self.refused(self.closed, self.compare)

    def test_trusted_roots_checked_before_allocation(self):
        alias = self.parent / "alias"
        alias.symlink_to(self.lab, target_is_directory=True)
        for field, lab in ((self.lab, self.lab), (alias, self.lab), (self.lab/"child", self.lab),
                           (self.lab, self.lab/"child"), (self.parent/"nested"/"field", self.lab)):
            with self.subTest(field=field, lab=lab), patch("engine_lab.synthetic_pair.SyntheticLab") as lab_factory:
                with self.assertRaisesRegex(ValueError, "root"):
                    self.pair_at(field, lab)
                lab_factory.assert_not_called()
        with patch.object(tempfile, "tempdir", str(self.field)):
            with self.assertRaisesRegex(ValueError, "root"):
                self.pair.evaluate("B")

    def test_reject_portably_equivalent_sibling_names_before_setup(self):
        # A trusted macOS temp volume may resolve distinct spellings to one inode.
        with patch("engine_lab.synthetic_pair.SyntheticLab") as lab_factory:
            with self.assertRaisesRegex(ValueError, "root"):
                self.pair_at(self.parent/"Café", self.parent/"CAFE\u0301")
            lab_factory.assert_not_called()

    def test_failed_studio_construction_releases_library(self):
        field = self.parent / "new"
        from studio.library import Library
        with patch("engine_lab._synthetic_lifetime.Studio", side_effect=RuntimeError("setup")):
            with patch.object(Library, "close", autospec=True, side_effect=Library.close) as close:
                with self.assertRaisesRegex(RuntimeError, "setup"):
                    self.pair_at(field, self.lab)
                close.assert_called_once()

    def test_export_drains_before_next_admission(self):
        entered, leave, save = self.gate()
        drained = Event()
        self.source.finish_capture.side_effect = drained.set
        def frames(stop):
            for i in range(35):
                yield i / 10, b"sample"
            self.assertTrue(stop.wait(WAIT))
        self.source.frames = frames
        def owns_fixture(session, cut, tag):
            return (session, cut["takeoff"], cut["end"], tag) == (1, 0., 3., 1)

        with patch.dict(self.studio._live_loop.__globals__, _member_owns_attempt=owns_fixture), \
                patch.object(self.studio, "_save", save):
            self.start()
            self.assertTrue(entered.wait(WAIT))
            self.pair.stop_live()
            self.assertTrue(drained.wait(WAIT))
            self.refused(self.busy, self.compare)
            leave.set()
            self.studio._live_thread.join(WAIT)
        self.assertTrue(self.compare().history)

    def test_other_pair_import_and_unpaired_mode_do_not_contend(self):
        other = self.pair_at(self.parent/"other", self.lab)
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.refused(self.busy, self.compare)
        self.assertTrue(other.evaluate("B").history)
        from engine_lab.manual_selection import SyntheticLab
        standalone = SyntheticLab("A", field_shared=True)
        from studio.service import Studio
        from studio.library import Library
        camera = Source(b"unpaired", live=True)
        legacy = Studio(Library(self.parent/"legacy"), admit_input=standalone.admit_input,
                        camera_factory=lambda *a, **kw: camera, file_factory=self.file)
        self.addCleanup(legacy.close)
        legacy.start_live("fixture", 0, False, [1])
        self.assertTrue(camera.idle.wait(WAIT))
        standalone.select(standalone.evaluate_revision("B", self.lab, self.rev))
        self.assertEqual(legacy.preview_packet()[:3], (b"unpaired", 1, 4))
        self.pair.stop_live()
        self.studio._live_thread.join(WAIT)
        entered, leave, self.file.side_effect = self.gate()
        jid, path, stream = self.studio.begin_upload("sample.mov")
        stream.close()
        self.studio.submit_import(jid, path)
        self.assertTrue(entered.wait(WAIT))
        self.assertTrue(self.compare().history)
        leave.set()

    def test_constructor_result_lost_after_activation(self):
        import signal
        from threading import enumerate as threads
        from engine_lab._synthetic_lifetime import Lifetime
        for method in (Lifetime.open, self.make.__init__):
            with self.subTest(returning=method.__qualname__):
                field = self.parent / "interrupted"
                before = set(threads())
                previous = sys.getprofile()
                def interrupt(frame, event, arg):
                    if event == "return" and frame.f_code is method.__code__:
                        sys.setprofile(previous)
                        os.kill(os.getpid(), signal.SIGINT)
                try:
                    with self.assertRaises(KeyboardInterrupt), ExitStack() as scope:
                        sys.setprofile(interrupt)
                        self.make("A", field, self.lab, parent=self.parent, scope=scope,
                                  camera_factory=self.camera, file_factory=self.file)
                finally:
                    sys.setprofile(previous)
                self.assertFalse(set(threads()) - before, "unowned threads after interrupted activation")
                self.pair_at(field, self.lab).close()

    def test_no_fallback_sources(self):
        for camera, file in ((None, self.file), (self.camera, None)):
            with self.subTest(camera=camera), self.assertRaises(TypeError), ExitStack() as scope:
                self.make("A", self.parent/"unused", self.lab, parent=self.parent, scope=scope,
                          camera_factory=camera, file_factory=file)
        self.assertFalse((self.parent/"unused").exists())

    def test_temp_rechecked_only_inside_admitted_evaluate(self):
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        with patch.object(tempfile, "tempdir", str(self.field/"nested")):
            self.refused(self.busy, lambda: self.pair.evaluate("B"))
            self.pair.stop_live()
            self.studio._live_thread.join(WAIT)
            with patch("engine_lab.manual_selection.TemporaryDirectory", side_effect=AssertionError("temp opened")):
                with self.assertRaisesRegex(ValueError, "outside Field"):
                    self.pair.evaluate("B")
        self.assertTrue(self.compare().history)
