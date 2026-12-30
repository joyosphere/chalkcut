"""Reader deadline probes on a disposable MOV and real decoder pipes."""
import unittest
from unittest.mock import patch

import test_live_reader as reader


class ReaderDeadlineTests(unittest.TestCase):
    # Borrow the synthetic input/launcher fixtures, not the other suite's tests.
    setUpClass = classmethod(reader.LiveReaderTests.setUpClass.__func__)
    setUp = reader.LiveReaderTests.setUp
    read = reader.LiveReaderTests.read
    launch = reader.LiveReaderTests.launch
    child = reader.LiveReaderTests.child

    def test_consumer_pause_preserves_remaining_media_times(self):
        with self.read() as (_, frames):
            expected = [(f.output_index, f.source_index, f.stamp.pts) for f in frames]
        self.assertEqual([row[0] for row in expected], list(range(20, 76)))

        # Advance only the reader's monotonic clock while the consumer holds a frame.
        now = 0
        with patch("studio.live_reader.monotonic", lambda: now), self.read(timeout=1) as (_, frames):
            observed = []
            for frame in frames:
                observed.append((frame.output_index, frame.source_index, frame.stamp.pts))
                now += 2
        self.assertEqual(observed, expected)

    def test_eof_wait_uses_only_remaining_read_budget(self):
        started = self.path.with_suffix(".reading")
        closing = self.path.with_suffix(".closing")

        # The child cannot signal EOF until the read interval has begun.
        def clock():
            if closing.exists():
                return 3.875
            started.touch()
            return 0.0

        tail = (f"while not os.path.exists({str(started)!r}): time.sleep(.005)\n"
                f"open({str(closing)!r}, 'wb').close()\n"
                "os.close(1); os.close(2); os.close(m)\n"
                "from threading import Event; Event().wait()")
        with self.child(tail), patch("studio.live_reader.monotonic", clock):
            with self.read(timeout=4) as (_, frames):
                # Only owner cleanup ends this child, even if the reader is descheduled.
                with patch.object(self.job, "wait", wraps=self.job.wait) as wait:
                    with self.assertRaisesRegex(TimeoutError, "decoder still running after pipe EOF"):
                        next(frames)
                    self.assertEqual(wait.call_args.args, (0.125,))
            self.assertEqual(self.job.wait(0)[0], "reaped")
