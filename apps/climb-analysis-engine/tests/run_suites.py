"""Run the named engine suites for CI: a skipped test fails unless --allow-skip names it.

An expected failure and a file without tests always fail.
"""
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
sys.path.append(str(Path.cwd().parent))  # Suites import studio and engine_lab; each must also run alone.
import onnx  # Pinned-mode cases must run in CI.

# Only tracked suites run. A name that is not tracked is an error, so a rename cannot drop a suite.
tracked = subprocess.check_output(["git", "ls-files", "--error-unmatch", "--", *args.suites], text=True)
# Loaded one by one, so that a file without tests cannot hide behind the tests of another file.
suites = {name: unittest.defaultTestLoader.loadTestsFromName(Path(name).stem) for name in tracked.splitlines()}
empty = [name for name, tests in suites.items() if not tests.countTestCases()]
suite = unittest.TestSuite(suites.values())
result = unittest.TextTestRunner(verbosity=2).run(suite)

refused = 0
for test, reason in result.skipped:
    allowed = test.id() in args.allow_skip
    refused += not allowed
    print(f"{'Allowed skip' if allowed else 'Skipped'}: {test.id()}: {reason}", file=sys.stderr)
for test, _ in result.expectedFailures:
    print(f"Expected failure: {test.id()}", file=sys.stderr)
for name in empty:
    print(f"No tests: {name}", file=sys.stderr)
print(f"Engine suites: tests={result.testsRun} skipped={len(result.skipped)}", file=sys.stderr)
if not result.testsRun:
    sys.exit("No tracked engine unit tests ran")
if empty:
    sys.exit(f"{len(empty)} engine test files hold no test. Add tests or stop naming the files.")
if refused:
    sys.exit(f"{refused} engine tests were skipped. Install what they need instead of skipping them.")
if result.expectedFailures:
    sys.exit(f"{len(result.expectedFailures)} engine tests failed behind expectedFailure. Fix them instead of hiding them.")
sys.exit(not result.wasSuccessful())
