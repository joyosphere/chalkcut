from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

RUNNER = Path(__file__).with_name("run_suites.py")
ENGINE = RUNNER.parents[1]
WORKFLOW = ENGINE.parents[1] / ".github/workflows/engine-unit.yml"
PASSING = "import unittest\n\n\nclass Sample(unittest.TestCase):\n    def test_runs(self):\n        pass\n"
SKIPPED = PASSING + "\n    @unittest.skip('needs a camera')\n    def test_camera(self):\n        pass\n"
CAMERA = "test_sample.Sample.test_camera"
EXPECTED = PASSING + "\n    @unittest.expectedFailure\n    def test_known(self):\n        self.fail('broken')\n"
KNOWN = "test_sample.Sample.test_known"


class RunSuitesTests(unittest.TestCase):
    """Runs the real script on a small repository, with a stand-in for the ONNX package."""

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.git("init", "-q")
        self.write("onnx.py", "")

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True)

    def write(self, name, text):
        (self.root / name).write_text(text)
        self.git("add", name)

    def run_suites(self, *args, cwd="."):
        result = subprocess.run([sys.executable, RUNNER, *args], cwd=self.root / cwd,
                                capture_output=True, text=True, timeout=30)
        return result.returncode, result.stdout + result.stderr

    def test_skipped_test_fails_and_is_named_with_its_reason(self):
        self.write("test_sample.py", SKIPPED)
        code, log = self.run_suites("test_sample.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn(f"Skipped: {CAMERA}: needs a camera", log)
        self.assertIn("tests=2 skipped=1", log)

    def test_only_the_skip_allowed_by_name_passes(self):
        self.write("test_sample.py", SKIPPED)
        code, log = self.run_suites("--allow-skip", CAMERA, "test_sample.py")
        self.assertEqual(code, 0, log)
        self.assertIn(f"Allowed skip: {CAMERA}: needs a camera", log)
        self.write("test_sample.py", SKIPPED + SKIPPED.partition("pass\n")[2].replace("camera", "printer"))
        code, log = self.run_suites("--allow-skip", CAMERA, "test_sample.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("Skipped: test_sample.Sample.test_printer: needs a printer", log)

    def test_run_without_skips_passes_and_failing_test_fails(self):
        self.write("test_sample.py", PASSING)
        code, log = self.run_suites("test_sample.py")
        self.assertEqual(code, 0, log)
        self.assertIn("tests=1 skipped=0", log)
        self.write("test_sample.py", PASSING.replace("pass", "self.fail('broken')"))
        self.assertNotEqual(self.run_suites("test_sample.py")[0], 0)

    def test_expected_failure_fails_and_is_named(self):
        self.write("test_sample.py", EXPECTED)
        for allowed in ([], ["--allow-skip", KNOWN]):
            code, log = self.run_suites(*allowed, "test_sample.py")
            self.assertNotEqual(code, 0, log)
            self.assertIn(f"Expected failure: {KNOWN}\n", log)

    def test_unexpected_success_fails(self):
        self.write("test_sample.py", EXPECTED.replace("self.fail('broken')", "pass"))
        code, log = self.run_suites("test_sample.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn(KNOWN, log)

    def test_no_test_at_all_fails(self):
        self.write("test_sample.py", "")
        code, log = self.run_suites("test_sample.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("No tracked engine unit tests ran", log)
        self.assertIn("No tests: test_sample.py\n", log)

    def test_file_without_tests_fails_and_is_named_beside_a_passing_file(self):
        self.write("test_sample.py", PASSING)
        self.write("test_empty.py", "")
        self.write("test_typo.py", PASSING.replace("test_runs", "check_runs"))
        code, log = self.run_suites("test_empty.py", "test_sample.py", "test_typo.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("No tests: test_empty.py\n", log)
        self.assertIn("No tests: test_typo.py\n", log)
        self.assertNotIn("No tests: test_sample.py", log)
        self.assertIn("tests=1 skipped=0", log)

    def test_one_run_names_every_problem(self):
        self.write("test_sample.py", EXPECTED + SKIPPED.removeprefix(PASSING))
        self.write("test_empty.py", "")
        code, log = self.run_suites("test_sample.py", "test_empty.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("No tests: test_empty.py\n", log)
        self.assertIn(f"Skipped: {CAMERA}: needs a camera\n", log)
        self.assertIn(f"Expected failure: {KNOWN}\n", log)

    def test_untracked_suite_fails_instead_of_being_left_out(self):
        self.write("test_sample.py", PASSING)
        (self.root / "test_local.py").write_text(PASSING)
        code, log = self.run_suites("test_sample.py", "test_local.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("test_local.py", log)

    def test_suite_that_imports_an_engine_package_runs_alone(self):
        (self.root / "tests").mkdir()
        self.write("tests/onnx.py", "")
        self.write("engine_package.py", "")
        self.write("tests/test_sample.py", "import engine_package\n" + PASSING)
        code, log = self.run_suites("test_sample.py", cwd="tests")
        self.assertEqual(code, 0, log)
        self.assertIn("tests=1 skipped=0", log)

    def test_missing_onnx_fails(self):
        self.write("test_sample.py", PASSING)
        self.write("onnx.py", "raise ImportError('no ONNX parser')\n")
        code, log = self.run_suites("test_sample.py")
        self.assertNotEqual(code, 0, log)
        self.assertIn("no ONNX parser", log)


def workflow_suites():
    """The test files that the workflow passes to the runner."""
    words = re.search(r"python3 run_suites\.py(.*(?:\n {10}.*)*)", WORKFLOW.read_text())[1].split()
    return [word for word in words if word.endswith(".py")]


def table_rows(text):
    """File, how CI runs it, and the needed tools or the reason, from each row of TESTS.md."""
    rows = [line.split("|")[1:4] for line in text.splitlines() if line.startswith("| `")]
    return [(name.strip(" `"), route.strip(), note.strip()) for name, route, note in rows]


def left_out_without_reason(rows):
    return [name for name, route, note in rows if route == "제외" and note in ("", "-", "없음")]


class InventoryTests(unittest.TestCase):
    """Compares the tracked test files and the workflow with TESTS.md. Needs no network and no engine package."""
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        tracked = subprocess.check_output(["git", "ls-files"], cwd=ENGINE, text=True).splitlines()
        cls.files = [name for name in tracked if re.fullmatch(r"test_.*\.py|.*_checks\.py", Path(name).name)]
        cls.rows = table_rows((ENGINE / "TESTS.md").read_text())

    def run_by(self, how):
        return [name for name, route, _ in self.rows if route == how]

    def test_every_test_file_is_listed_once(self):
        self.assertCountEqual([name for name, *_ in self.rows], self.files)

    def test_workflow_runs_the_files_listed_as_direct(self):
        self.assertCountEqual([f"tests/{name}" for name in workflow_suites()], self.run_by("직접"))
        self.assertEqual(self.run_by("별도 단계"), ["tests/test_run_suites.py"])
        self.assertIn("python3 -m unittest -v test_run_suites\n", WORKFLOW.read_text())

    def test_file_left_out_needs_a_reason(self):
        for note in ("없음", "", " ", "-"):
            with self.subTest(note):
                rows = table_rows(f"| `tests/test_a.py` | 제외 | {note} | 4 | 1.7 |\n")
                self.assertEqual(left_out_without_reason(rows), ["tests/test_a.py"])
        self.assertEqual(left_out_without_reason(table_rows("| `tests/test_a.py` | 제외 | 카메라가 필요하다 | 4 | - |")), [])
        self.assertEqual(left_out_without_reason(self.rows), [])

    def test_other_files_run_through_a_direct_file(self):
        paths = {Path(name).stem: name for name in self.files}
        for name, route, _ in self.rows:
            if route in ("직접", "별도 단계", "제외"):
                continue
            with self.subTest(name):
                entry = f"tests/{route.strip('`')}"
                self.assertIn(entry, self.run_by("직접"))
                reached, queue = set(), [entry]
                while queue:
                    text = (ENGINE / queue.pop()).read_text()
                    modules = re.findall(r"^(?:from studio )?(?:from|import) (\w+)", text, re.M)
                    new = {paths[module] for module in modules if module in paths} - reached
                    reached |= new
                    queue += new
                self.assertIn(name, reached, f"{entry} does not import it")


if __name__ == "__main__":
    unittest.main()
