"""Run the named engine suites for CI: a skipped test fails unless --allow-skip names it."""
from argparse import ArgumentParser
from pathlib import Path
import subprocess
import sys
import unittest

parser = ArgumentParser(description=__doc__)
parser.add_argument("--allow-skip", action="append", default=[], metavar="TEST_ID",
                    help="full id of a test that cannot run in CI; docs/harness.md gives its reason")
parser.add_argument("suites", nargs="+", metavar="FILE")
args = parser.parse_args()

sys.path.insert(0, ".")
import onnx  # Pinned-mode cases must run in CI.

# Only tracked suites run. A name that is not tracked is an error, so a rename cannot drop a suite.
tracked = subprocess.check_output(["git", "ls-files", "--error-unmatch", "--", *args.suites], text=True)
modules = [Path(name).stem for name in tracked.splitlines()]
suite = unittest.defaultTestLoader.loadTestsFromNames(modules)
result = unittest.TextTestRunner(verbosity=2).run(suite)

refused = 0
for test, reason in result.skipped:
    allowed = test.id() in args.allow_skip
    refused += not allowed
    print(f"{'Allowed skip' if allowed else 'Skipped'}: {test.id()}: {reason}", file=sys.stderr)
print(f"Engine suites: tests={result.testsRun} skipped={len(result.skipped)}", file=sys.stderr)
if not result.testsRun:
    sys.exit("No tracked engine unit tests ran")
if refused:
    sys.exit(f"{refused} engine tests were skipped. Install what they need instead of skipping them.")
sys.exit(not result.wasSuccessful())
