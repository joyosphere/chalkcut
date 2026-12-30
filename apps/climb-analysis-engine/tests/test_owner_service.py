"""Private service contract; the ABI double never creates an OS child."""
import signal
import sys
from collections import Counter
from pathlib import Path
from threading import Condition, Event, get_ident
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from studio._owner_service import OwnerService


class Child:
    def __init__(self):
        self.at = {op: Event() for op in ("reserve", "spawn", "poll", "stop")}
        self.calls = Counter()
        self.gate = Event()
        self.block = self.error = self.status = None
        self.threads = set()

    def call(self, op):
        self.threads.add(get_ident())
        self.calls[op] += 1
        if self.block == "reap" and op in ("poll", "stop") and self.calls[op] == 1:
            raise InterruptedError("retry")
        self.at[op].set()
        if self.block == op and not self.gate.wait(3):
            raise AssertionError("test barrier expired")
        return self


class Native(dict):
    def reserve(self, path, options, env):
        return self[path].call("reserve")

    def spawn(self, c):
        c.call("spawn")
        if c.error:
            raise OSError(c.error)

    def owns_child(self, c):
        return c.error == "interrupted"

    def stop(self, c):
        c.call("stop")
        if c.block != "reap":
            c.status = 9

    def poll(self, c):
        c.call("poll")
        if c.status == "lost":
            raise ChildProcessError()
        return c.status


class IdleCondition(Condition):
    def __init__(self):
        super().__init__()
        self.waiting = Event()

    def wait(self, timeout=None):
        # register must acquire this same lock, so it cannot overtake the wait.
        self.waiting.set()
        return super().wait(timeout)


class RegistrationTests(unittest.TestCase):
    def setUp(self):
        self.child = Child()
        self.child.status = 0
        self.spec = (b"/decoder", (), ())
        self.cv = IdleCondition()
        with patch("studio._owner_service.Condition", return_value=self.cv):
            self.owner = OwnerService(Native({self.spec[0]: self.child}))
        self.addCleanup(self.close_owner)
        self.assertTrue(self.cv.waiting.wait(2))

    def close_owner(self):
        self.owner.shutdown()
        self.assertTrue(self.owner.drain(2))

    def interrupt_notification(self, wake_first):
        original = KeyboardInterrupt("registration interrupted")
        notify = self.cv.notify

        def interrupt(signum, frame):
            raise original

        def during_notify():
            self.assertEqual(len(self.owner._active), 1)
            if wake_first:
                notify()
            signal.raise_signal(signal.SIGINT)

        previous = signal.signal(signal.SIGINT, interrupt)
        try:
            with patch.object(self.cv, "notify", during_notify):
                with self.assertRaises(KeyboardInterrupt) as caught:
                    self.owner.register(self.spec)
            self.assertIs(caught.exception, original)
            with self.cv:
                self.assertFalse(self.owner._active, "registration survived interruption")
                self.assertFalse(self.child.calls, "abandoned job reached the owner ABI")
        finally:
            signal.signal(signal.SIGINT, previous)

    def test_interrupt_before_notify(self):
        self.interrupt_notification(False)

    def test_interrupt_after_notify(self):
        self.interrupt_notification(True)

    def test_normal_registration_wakes_idle_owner(self):
        job = self.owner.register(self.spec)
        self.assertEqual(job.wait(2), ("reaped", 0, None))
        self.assertEqual(self.child.calls, Counter(reserve=1, spawn=1, poll=1))
        self.assertEqual(self.child.threads, {self.owner._thread.ident})


class OwnerTests(unittest.TestCase):
    def setUp(self):
        self.native = Native()
        self.service = OwnerService(self.native)

    def add(self, wait_for=None, **settings):
        c = Child()
        vars(c).update(settings)
        path = b"/decoder%d" % len(self.native)
        self.native[path] = c
        job = self.service.register((path, (), ()))
        if wait_for:
            self.assertTrue(c.at[wait_for].wait(1))
        return c, job

    def tearDown(self):
        for c in self.native.values():
            c.status = 0
            c.gate.set()
        self.service.shutdown()
        self.service.drain(2)

    def test_interrupted_registration_preserves_sibling(self):
        sibling, job = self.add("reserve", block="reserve", status=0)
        orphan = self.native[b"/abandoned"] = Child()
        with patch.object(self.service._cv, "notify", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.service.register((b"/abandoned", (), ()))
        with self.service._cv:
            self.assertEqual(set(self.service._active), {job})
        sibling.gate.set()
        self.assertEqual(job.wait(2), ("reaped", 0, None))
        self.assertEqual(sibling.calls, Counter(reserve=1, spawn=1, poll=1))
        self.assertFalse(orphan.calls)

    def test_shutdown_before_spawn(self):
        c, job = self.add("reserve", block="reserve")
        self.service.shutdown()
        with self.assertRaises(RuntimeError):
            self.add()
        c.gate.set()
        self.assertEqual(job.wait(1), ("cancelled", None, "shutdown"))
        self.assertEqual(c.calls, Counter(reserve=1))

    def test_shutdown_during_spawn(self):
        c, job = self.add("spawn", block="spawn")
        self.service.shutdown()
        self.assertFalse(self.service.drain(.01))
        c.gate.set()
        self.assertTrue(self.service.drain(1), "stop was not delivered before drain")
        self.assertEqual(job.wait(0), ("reaped", 9, "shutdown"))
        self.assertEqual(c.calls, Counter(reserve=1, spawn=1, stop=1, poll=1))

    def test_duplicate_stop_and_sibling(self):
        sibling, other = self.add("poll")
        c, job = self.add("spawn", block="spawn")
        self.service.stop(job, "consumer")
        self.service.stop(job, "duplicate")
        c.gate.set()
        self.assertEqual(job.wait(1), ("reaped", 9, "consumer"))
        self.assertIsNone(other.wait(0))
        sibling.status = 37 << 8
        self.assertEqual(other.wait(1), ("reaped", 37 << 8, None))
        self.assertEqual((c.calls["stop"], sibling.calls["stop"]), (1, 0))
        self.assertEqual(c.threads, sibling.threads)
        self.assertNotIn(get_ident(), c.threads)
        self.assertEqual(len(c.threads), 1)

    def test_reap_still_pending_after_stop(self):
        c, job = self.add("poll", block="reap")
        self.service.shutdown()
        self.assertTrue(c.at["stop"].wait(1))
        self.assertFalse(self.service.drain(.01))
        self.assertIsNone(job.wait(0))
        c.status = 9
        self.assertTrue(self.service.drain(1))
        self.assertEqual(job.wait(0), ("reaped", 9, "shutdown"))
        self.assertEqual(c.calls["stop"], 2)  # One interruption, one delivery.
        self.assertGreaterEqual(c.calls["poll"], 3)

    def test_lost_then_natural_zero(self):
        for status, outcome in [("lost", ("lost", None, None)), (0, ("reaped", 0, None))]:
            c, job = self.add(status=status)
            self.assertEqual(job.wait(1), outcome)
            self.assertEqual(c.calls, Counter(reserve=1, spawn=1, poll=1))
            self.assertNotIn(get_ident(), c.threads)
            self.assertEqual(len(c.threads), 1)

    def test_spawn_errors(self):
        for error, outcome in [("missing", ("failed", "missing", None)),
                               ("interrupted", ("reaped", 9, "interrupted"))]:
            with self.subTest(error=error):
                c, job = self.add(error=error)
                self.assertEqual(job.wait(1), outcome)
                self.assertEqual(c.calls["spawn"], 1)
                self.assertEqual(c.calls["stop"], int(error == "interrupted"))


if __name__ == "__main__":
    unittest.main()
