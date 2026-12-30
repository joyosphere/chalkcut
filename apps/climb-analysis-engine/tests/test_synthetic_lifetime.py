"""Exercise only trusted fictional pins, byte frames, and temporary sibling roots."""
import os
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from threading import Barrier, Event, Thread, current_thread
from types import SimpleNamespace
from unittest.mock import Mock, patch

from field_service_checks import Source, WAIT


class LifetimeTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("CHALKCUT_INPUT_RELEASE", None)
        self.enterContext(patch.dict(sys.modules))
        for key in list(sys.modules):
            if key.startswith("studio.") or key in ("studio", "engine_lab._synthetic_lifetime",
                                                    "engine_lab.manual_selection"):
                del sys.modules[key]
        sys.modules.update(cv2=SimpleNamespace(), numpy=SimpleNamespace(zeros=lambda *a, **k: b"", uint8=int))
        from engine_lab._synthetic_lifetime import Lifetime, PairBusy, PairClosed
        from studio import service
        from studio.input_release import InputSource
        self.make, self.busy, self.closed = Lifetime, PairBusy, PairClosed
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
        from engine_lab.manual_selection import SyntheticLab
        self.engine = SyntheticLab("A", field_shared=True)
        self.pool = self.enterContext(ThreadPoolExecutor(max_workers=5))
        self.pair = self.pair_at(self.field, self.lab)
        self.studio = self.pair._studio
        for root in (self.field, self.lab):
            (root / "sentinel").write_bytes(root.name.encode())

    def pair_at(self, field, lab):
        self.assertEqual(field.parent, lab.parent)
        self.assertNotEqual(field.resolve(), lab.resolve())
        self.assertFalse(Path(tempfile.gettempdir()).resolve().is_relative_to(field.resolve()))
        pair = self.make(field, admit_input=self.engine.admit_input,
                         camera_factory=self.camera, file_factory=self.file)
        self.addCleanup(pair.close)
        pair.open()
        return pair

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
        return self.pair.run_batch(self.engine.evaluate_revision, "B", self.lab, self.rev)

    def internal(self):
        return self.pair.run_batch(self.engine.evaluate, "B")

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
                for call in (self.internal, self.compare):
                    self.refused(self.busy, call)
            self.assertEqual(self.files(), before)
            release.set()
        started.result(WAIT)
        self.assertTrue(self.source.idle.wait(WAIT))
        self.assertEqual(self.studio.preview_packet()[:3], (b"next", 1, 2))
        self.engine.select(pending)

    def test_both_batches_preserve_winner_and_field_state(self):
        for pin, batch in (("A", self.internal), ("B", self.compare)):
            entered, leave, self.steps[pin] = self.gate()
            future = self.pool.submit(batch)
            self.assertTrue(entered.wait(WAIT))
            state = self.studio.snapshot(), self.studio.preview_packet(), self.files()
            for call in (self.start, self.compare, self.internal):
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
                    self.refused(self.busy, lambda: self.pair.run_batch(self.engine.evaluate_revision, "B", self.lab, "f"*64))
                    leave.set()
                    self.studio._live_thread.join(WAIT)
                self.assertEqual(self.studio.live["detail"], phase)
                self.steps.clear()
                self.assertTrue(self.compare().history)

    def test_batch_and_close_errors(self):
        pending = self.compare()
        with self.assertRaises(FileNotFoundError):
            self.pair.run_batch(self.engine.evaluate_revision, "B", self.lab, "f"*64)
        with self.assertRaises(ValueError):
            self.engine.select(pending)
        self.start()
        stop = self.studio.stop_live
        def fail_stop():
            stop()
            raise RuntimeError("stop failed")
        with patch.object(self.studio, "stop_live", fail_stop):
            with self.assertRaisesRegex(RuntimeError, "stop failed"):
                self.pair.close()
        self.refused(self.closed, self.compare)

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

    def interrupted_worker(self):
        import signal
        resume = Event()
        workers = []
        set_ident = Thread._set_ident
        def bootstrap(thread):
            if thread.name == "field-live":
                workers.append(thread)
                os.kill(os.getpid(), signal.SIGINT)
                resume.wait(WAIT)
            set_ident(thread)
        with patch.object(Thread, "_set_ident", bootstrap), self.assertRaises(KeyboardInterrupt):
            self.start()
        self.assertEqual(len(workers), 1)
        self.assertIsNone(workers[0].ident)
        return workers[0], resume

    def test_interrupted_native_launch_blocks_batches(self):
        worker, resume = self.interrupted_worker()
        for batch in (self.compare, self.internal):
            self.refused(self.busy, batch)
        resume.set()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.refused(self.busy, self.compare)
        self.pair.stop_live()
        worker.join(WAIT)
        self.assertTrue(self.compare().history)

    def test_close_joins_interrupted_native_launch(self):
        worker, resume = self.interrupted_worker()
        self.assert_close_waits(resume)
        self.assertFalse(worker.is_alive())
        self.assertFalse(self.studio._importer.is_alive())

    def test_interruption_before_native_launch_recovers(self):
        start = Thread.start
        def interrupt(thread):
            if thread.name == "field-live":
                raise KeyboardInterrupt
            start(thread)
        with patch.object(Thread, "start", interrupt), self.assertRaises(KeyboardInterrupt):
            self.start()
        self.assertIsNone(self.studio._live_thread)
        self.assertTrue(self.compare().history)
        self.pair.close()
        self.assertFalse(self.studio._importer.is_alive())

    def assert_sigint_at(self, matches, call):
        import signal
        previous = sys.getprofile()
        def interrupt(frame, event, fn):
            if matches(frame, event, fn):
                sys.setprofile(previous)
                os.kill(os.getpid(), signal.SIGINT)
        try:
            with self.assertRaises(KeyboardInterrupt):
                sys.setprofile(interrupt)
                call()
        finally:
            sys.setprofile(previous)

    def interrupt_admission(self, call):
        pair = self.pair
        def unlocked(frame, event, fn):
            return (event == "c_return" and frame.f_code is pair._admit.__code__
                    and getattr(fn, "__self__", None) is pair._lock and fn.__name__ == "__exit__")
        self.assert_sigint_at(unlocked, call)

    def assert_admission_recovers(self, call):
        self.interrupt_admission(call)
        self.assertIsNone(self.pair._owner, "ticket stranded after admission")
        self.assertTrue(self.compare().history)
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.pool.submit(self.pair.close).result(WAIT)
        self.assertFalse(self.studio._live_thread.is_alive())
        self.pair_at(self.field, self.lab).close()
        self.assertFalse(self.studio._importer.is_alive())
        self.assertFalse(self.pair._launcher.is_alive())

    def test_live_admission_interrupt(self):
        self.assert_admission_recovers(self.start)

    def test_revision_admission_interrupt(self):
        self.assert_admission_recovers(self.compare)

    def test_internal_admission_interrupt(self):
        self.assert_admission_recovers(self.internal)

    def test_interrupted_losers_preserve_accepted_batch(self):
        entered, release, self.steps["B"] = self.gate()
        batch = self.pool.submit(self.compare)
        try:
            self.assertTrue(entered.wait(WAIT))
            import signal
            admit = self.pair._admit
            def interrupt(*args):
                try:
                    return admit(*args)
                finally:
                    os.kill(os.getpid(), signal.SIGINT)
            for call in (self.start, self.compare, self.internal):
                with patch.object(self.pair, "_admit", interrupt), self.assertRaises(KeyboardInterrupt):
                    call()
                self.refused(self.busy, self.start)
            self.camera.assert_not_called()
        finally:
            release.set()
        self.assertTrue(batch.result(WAIT).history)

    def test_interrupt_during_claimed_publication_keeps_live(self):
        import signal
        entered, release, block = self.gate()
        self.valid.side_effect = lambda ids: (block(), True)[1]
        queue = self.pair._requests
        def put(request):
            queue.put(request)
            self.assertTrue(entered.wait(WAIT))
            os.kill(os.getpid(), signal.SIGINT)
        try:
            with patch.object(self.pair, "_requests", SimpleNamespace(put=put)):
                with self.assertRaises(KeyboardInterrupt):
                    self.start()
            self.refused(self.busy, self.compare)
        finally:
            release.set()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.refused(self.busy, self.compare)
        self.pair.close()
        self.assertFalse(self.studio._live_thread.is_alive())

    def test_interrupted_construction_closes_importer_before_reopen(self):
        from threading import setprofile, getprofile
        import signal
        field = self.parent / "reopen"
        importer = []
        def started(frame, event, arg):
            if (event == "return" and frame.f_code is Thread.start.__code__
                    and frame.f_locals["self"].name == "field-import"):
                importer.append(frame.f_locals["self"])
                os.kill(os.getpid(), signal.SIGINT)
        old, old_threads = sys.getprofile(), getprofile()
        try:
            setprofile(started)
            sys.setprofile(started)
            with self.assertRaises(KeyboardInterrupt):
                self.pair_at(field, self.lab)
        finally:
            sys.setprofile(old)
            setprofile(old_threads)
        self.assertEqual(len(importer), 1)
        self.assertFalse(importer[0].is_alive(), "failed constructor orphaned importer")
        self.pair_at(field, self.lab).close()

    def test_interrupted_launcher_constructor_reopens_field(self):
        field = self.parent / "again"
        def constructing(frame, event, arg):
            return (event == "call" and frame.f_code is Thread.__init__.__code__
                    and frame.f_locals["name"] == "synthetic-pair-launch")
        from threading import enumerate as threads
        before = set(threads())
        self.assert_sigint_at(constructing, lambda: self.pair_at(field, self.lab))
        self.assertFalse([t for t in threads() if t.name == "field-import" and t not in before])
        self.pair_at(field, self.lab).close()

    def contended_return(self, batch):
        from time import monotonic, sleep
        import signal
        pair = self.pair
        held, leave, pause = self.gate()
        in_batch = Event()
        def work():
            in_batch.set()
            self.assertTrue(held.wait(WAIT))
        self.steps["B"] = work
        def competitor():
            self.assertTrue(in_batch.wait(WAIT))
            def trace(frame, event, arg):
                if event == "line" and frame.f_code is pair._admit.__code__ and pair._lock.locked():
                    pause()
                return trace
            sys.settrace(trace)
            try:
                with self.assertRaises(self.busy):
                    self.start()
            finally:
                sys.settrace(None)
        def sender():
            self.assertTrue(held.wait(WAIT))
            deadline = monotonic() + WAIT
            while monotonic() < deadline:
                frames = sys._current_frames().values()
                if any(f.f_code is pair._handoff.__code__ for f in frames):
                    os.kill(os.getpid(), signal.SIGINT)
                    return
                sleep(.001)
            self.fail("batch did not reach contended handoff")
        loser, signaler = self.pool.submit(competitor), self.pool.submit(sender)
        try:
            with self.assertRaises(KeyboardInterrupt):
                batch()
            ticket = pair._owner
        finally:
            leave.set()
        loser.result(WAIT)
        signaler.result(WAIT)
        self.assertTrue(ticket.handed_off.wait(WAIT), "completed batch stranded its ticket")
        self.assertTrue(self.compare().history)
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        pair.close()
        self.assertFalse(self.studio._live_thread.is_alive())
        self.assertFalse(self.studio._importer.is_alive())
        self.pair_at(self.field, self.lab).close()

    def test_contended_internal_return(self):
        self.contended_return(self.internal)

    def test_contended_revision_return(self):
        self.contended_return(self.compare)

    def test_late_ticket_cannot_release_current_batch(self):
        self.start()
        old = self.pair._owner
        self.pair.stop_live()
        self.studio._live_thread.join(WAIT)
        entered, leave, self.steps["B"] = self.gate()
        batch = self.pool.submit(self.compare)
        try:
            self.assertTrue(entered.wait(WAIT))
            self.pair._handoff(old)
            self.refused(self.busy, self.start)
        finally:
            leave.set()
        self.assertTrue(batch.result(WAIT).history)

    def test_cancelled_publication_cannot_start_later(self):
        import signal
        queue, unpublished = self.pair._requests, []
        def interrupt(request):
            unpublished.append(request)
            os.kill(os.getpid(), signal.SIGINT)
        with patch.object(self.pair, "_requests", SimpleNamespace(put=interrupt)):
            with self.assertRaises(KeyboardInterrupt):
                self.start()
        queue.put(unpublished.pop())
        self.assertTrue(self.compare().history)
        self.pair.close()
        self.camera.assert_not_called()

    def test_other_lifetime_and_existing_import_do_not_contend(self):
        other = self.pair_at(self.parent / "other", self.lab)
        self.start()
        self.assertTrue(self.source.idle.wait(WAIT))
        self.refused(self.busy, self.compare)
        self.assertTrue(other.run_batch(self.engine.evaluate, "B").history)
        self.pair.stop_live()
        self.studio._live_thread.join(WAIT)
        entered, leave, self.file.side_effect = self.gate()
        jid, path, stream = self.studio.begin_upload("fixture.mov")
        stream.close()
        self.studio.submit_import(jid, path)
        self.assertTrue(entered.wait(WAIT))
        self.assertTrue(self.compare().history)
        leave.set()

    def test_setup_error_before_importer_releases_library(self):
        field = self.parent / "setup"
        with patch.dict(os.environ, CHALKCUT_INPUT_RELEASE="conflict"):
            with self.assertRaisesRegex(ValueError, "conflicts"):
                self.pair_at(field, self.lab)
        self.pair_at(field, self.lab).close()

    def test_unpaired_shared_selection_remains_independent(self):
        from engine_lab.manual_selection import SyntheticLab
        from studio.library import Library
        from studio.service import Studio
        standalone = SyntheticLab("A", field_shared=True)
        camera = Source(b"unpaired", live=True)
        studio = Studio(Library(self.parent / "legacy"), admit_input=standalone.admit_input,
                        camera_factory=lambda *a, **kw: camera, file_factory=self.file)
        self.addCleanup(studio.close)
        studio.start_live("fixture", 0, False, [1])
        self.assertTrue(camera.idle.wait(WAIT))
        standalone.select(standalone.evaluate_revision("B", self.lab, self.rev))
        self.assertEqual(studio.preview_packet()[:3], (b"unpaired", 1, 4))

    def test_constructor_return_before_caller_receipt(self):
        from threading import enumerate as threads
        field = self.parent / "receipt"
        before = set(threads())
        received = None
        def construct():
            nonlocal received
            received = self.make(field, admit_input=self.engine.admit_input,
                                 camera_factory=self.camera, file_factory=self.file)
        def returning(frame, event, fn):
            return event == "return" and frame.f_code is self.make.__init__.__code__
        self.assert_sigint_at(returning, construct)
        self.assertIsNone(received)
        remaining = {t.name for t in threads() if t not in before and t.is_alive()}
        try:
            self.pair_at(field, self.lab).close()
            reopened = True
        except RuntimeError:
            reopened = False
        self.assertEqual((remaining, reopened), (set(), True))

    def test_activation_return_inside_owned_scope(self):
        from contextlib import ExitStack
        field = self.parent / "activated"
        workers = []
        def use():
            with ExitStack() as scope:
                owner = self.make(field, admit_input=self.engine.admit_input,
                                  camera_factory=self.camera, file_factory=self.file)
                scope.callback(owner.close)
                owner.open()
                self.fail("interrupted activation returned to caller")
        def returning(frame, event, fn):
            if event == "return" and frame.f_code is self.make.open.__code__:
                owner = frame.f_locals["self"]
                workers.extend((owner._launcher, owner._studio._importer))
                return True
        self.assert_sigint_at(returning, use)
        self.assertEqual(len(workers), 2)
        self.assertFalse(any(t.is_alive() for t in workers))
        self.pair_at(field, self.lab).close()

    def test_failed_activation_cannot_restart_disposed_owner(self):
        owner = self.make(self.parent / "failed", admit_input=self.engine.admit_input,
                          camera_factory=self.camera, file_factory=self.file)
        self.addCleanup(owner.close)
        with patch.object(Thread, "start", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            owner.open()
        with patch.object(Thread, "start", side_effect=AssertionError("retried native launch")):
            with self.assertRaisesRegex(RuntimeError, "single use"):
                owner.open()
