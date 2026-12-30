import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

from file_clock_checks import FileClockTests
from field_client_checks import FieldClientTests
from field_launcher_checks import LauncherTests
from field_library_checks import FieldLibraryTests
from field_server_checks import FieldServerTests
from studio_marker_checks import PrintedStickerTests

ENGINE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE_ROOT))
from studio import test_engine as engine_regression

TOOL = ENGINE_ROOT / "engine_lab/release_source.py"
FILES = ("FIELD-CONSOLE.md", "Open Field Console.command",
         *(f"studio/{s}.py" for s in "__init__ engine library media server service stickers test_engine".split()),
         *("studio/static/" + s for s in ("app.css", "app.js", "index.html", "review.css",
                                          "review-timeline.js", "brand/chalkcut-wordmark.svg")),
         *(f"studio/static/fonts/{font}{ext}" for font in ("bodoni-moda", "syne", "martianmono")
           for ext in (".ttf", "-OFL.txt")))


# Case names from the verified seal, independent of the loaded regression module.
ORIGINAL_ENGINE_CASES = {
    "DecisionTests": (
        "test_initial_already_above_boundary_confirms_and_backdates",
        "test_landing_cut_uses_first_contact_not_confirmation",
        "test_preroll_excluded_from_minimum_duration",
        "test_preroll_one_second_before_takeoff",
        "test_loss_never_invents_landing",
        "test_bilateral_up_refutes_landing",
        "test_thigh_cannot_initiate_or_confirm_alone",
        "test_same_side_anchor_and_no_double_counting",
        "test_thigh_backup_requires_same_side_contact_anchor",
        "test_limb_evidence_has_equal_weight_but_no_sole_cannot_confirm",
        "test_weighted_backups_can_confirm_with_observed_bilateral_contact",
        "test_unknown_is_not_credited_and_long_unknown_resets",
        "test_reliable_bilateral_down_fast_path",
        "test_terminal_edge_contact_can_complete_recent_direct_bilateral_only",
        "test_terminal_edge_contact_cannot_start_extend_or_bridge_gap",
        "test_edge_geometry_requires_measured_heel_ankle_and_outside_toes",
        "test_short_primary_contact_then_loss_does_not_land",
        "test_near_line_split_or_uncertain_primary_cannot_fast_confirm",
        "test_short_occlusion_breaks_fast_primary_confirmation",
        "test_reset_clears_all_previous_start_credit",
        "test_geometry_or_identity_reset_discards_unresolved",
        "test_five_hz_observations_can_confirm_start_and_landing",
        "test_irregular_live_cadence_uses_source_time",
        "test_unobserved_long_gap_does_not_earn_contact_time",
        "test_missing_sample_at_five_hz_does_not_earn_credit",
        "test_three_hz_cadence_confirms_without_long_gap_credit",
        "test_stretched_unknown_observations_cannot_confirm_start",
        "test_pts_not_frame_counts_and_gap_cannot_confirm",
    ),
    "BackgroundMotionTests": (
        "test_empty_and_static_background_do_not_move",
        "test_broad_camera_translation_is_detected",
        "test_local_person_motion_is_not_camera_motion",
    ),
}


def load_tests(loader, standard_tests, pattern):
    standard_tests.addTests(loader.loadTestsFromModule(engine_regression))
    return standard_tests


class EngineRegressionRegistrationTests(unittest.TestCase):
    def test_original_engine_cases_are_registered_once(self):
        def leaves(suite):
            for entry in suite:
                if isinstance(entry, unittest.TestSuite):
                    yield from leaves(entry)
                else:
                    yield entry.id()

        # Use the same tracked candidates as .github/workflows/engine-unit.yml.
        candidates = ("test_release_source.py", "test_dataset.py", "test_field_detector_input.py")
        tracked = subprocess.check_output(
            ["git", "ls-files", "--", *candidates], cwd=ENGINE_ROOT / "tests", text=True)
        modules = [Path(name).stem for name in tracked.splitlines()]
        suite = unittest.TestLoader().loadTestsFromNames(modules)
        prefix = "studio.test_engine."
        expected = [f"{prefix}{cls}.{name}" for cls, cases in ORIGINAL_ENGINE_CASES.items()
                    for name in cases]
        actual = [test_id for test_id in leaves(suite) if test_id.startswith(prefix)]
        self.assertCountEqual(actual, expected)


class SourceSnapshotTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / "source"
        self.snap = self.base / "snapshot.zip"
        for name in FILES:
            path = self.root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(b"\xff" + name.encode())

    def cli(self, *args):
        return subprocess.run([sys.executable, TOOL, *args], capture_output=True, text=True, timeout=5)

    def ok(self, *args):
        result = self.cli(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def test_published_list(self):
        self.assertCountEqual(self.ok("list").splitlines(), FILES)

    def test_relocated_tree_reconstructs_byte_for_byte(self):
        first = self.ok("seal", self.root, self.snap)
        moved = self.base / "moved"
        self.root.rename(moved)
        second = self.ok("seal", moved, self.base / "copy.zip")
        self.assertRegex(first, r"^[a-f0-9]{64}$")
        self.assertEqual(first, second)
        with ZipFile(self.snap) as archive:
            self.assertCountEqual(archive.namelist(), (*FILES, "manifest.json"))
            manifest = json.loads(archive.read("manifest.json"))
            for name in FILES:
                original = b"\xff" + name.encode()
                self.assertEqual((moved / name).read_bytes(), original)
                self.assertEqual(archive.read(name), original)
                self.assertEqual(manifest[name], hashlib.sha256(original).hexdigest())

    def test_one_byte_changes_id(self):
        before = self.ok("seal", self.root, self.snap)
        (self.root / FILES[0]).write_bytes(b"\xfe" + FILES[0].encode())
        self.assertNotEqual(before, self.ok("seal", self.root, self.base / "changed.zip"))

    def test_never_opens_private_files_or_enumerates_source(self):
        for name in ("private.mov", "trace.json"):
            (self.root / name).touch()
        guard = """import os, runpy, sys
sys.argv = sys.argv[1:]
def audit(event, args):
    if event == 'open' and str(args[0]).endswith(('private.mov', 'trace.json')):
        raise AssertionError('unapproved read')
    if event in ('os.listdir', 'os.scandir') and (isinstance(args[0], int)
            or str(args[0]).startswith(sys.argv[2])):
        raise AssertionError('source enumeration')
sys.addaudithook(audit)
runpy.run_path(sys.argv[0], run_name='__main__')
"""
        result = subprocess.run([sys.executable, "-c", guard, TOOL, "seal", self.root, self.snap],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.snap.exists())
        with ZipFile(self.snap) as archive:
            self.assertCountEqual(archive.namelist(), (*FILES, "manifest.json"))

    def refused(self, *args):
        self.assertNotEqual(self.cli(*args).returncode, 0, args)

    def test_partial_source_leaves_no_snapshot(self):
        (self.root / FILES[-1]).unlink()
        self.refused("seal", self.root, self.snap)
        self.assertFalse(self.snap.exists())

    def test_links_in_source_ancestry_directory_or_leaf(self):
        for path in (self.root / FILES[0], self.root / "studio", self.root, self.base):
            with self.subTest(path=path):
                target = self.base / (path.name + ".zip")
                link = path.with_name(path.name + "-link")
                path.rename(link)
                try:
                    path.symlink_to(link)
                    self.refused("seal", self.root, target)
                    self.assertFalse(target.exists())
                finally:
                    path.unlink()
                    link.rename(path)

    def test_unsafe_destination_and_traversal(self):
        alias = self.base / "alias"
        alias.symlink_to(self.root)
        existing = self.base / "keep"
        existing.write_bytes(b"keep")
        for src, dst in ((self.root, self.root / "studio/out"), (self.root, alias / "out"),
                         (self.root, existing), (self.root, alias), (self.root, self.root / "../out"),
                         (self.root / "../source", self.snap)):
            with self.subTest(src=src, dst=dst):
                self.refused("seal", src, dst)
        self.assertEqual(existing.read_bytes(), b"keep")
        self.assertFalse((self.root / "out").exists())

    def test_hardlinked_private_input_and_fifo(self):
        path = self.root / FILES[0]
        path.rename(self.base / "private")
        os.link(self.base / "private", path)
        self.refused("seal", self.root, self.snap)
        path.unlink()
        os.mkfifo(path)
        self.refused("seal", self.root, self.snap)
        self.assertFalse(self.snap.exists())

    def test_verify_requires_pinned_id_and_unlinked_path(self):
        pin = self.ok("seal", self.root, self.snap)
        self.assertEqual(self.ok("verify", self.snap, pin), pin)
        self.refused("verify", self.snap, "0" * 64)
        alias = self.base / "alias"
        alias.symlink_to(self.snap)
        self.refused("verify", alias, pin)

    def test_verify_rejects_tampered_missing_and_unapproved_members(self):
        pin = self.ok("seal", self.root, self.snap)
        forged = self.base / "forged.zip"
        for case in ("payload", "manifest", "missing", "../escape", "private.mov"):
            with self.subTest(case=case), ZipFile(self.snap) as original:
                with ZipFile(forged, "w") as altered:
                    for entry in original.infolist():
                        name = entry.filename
                        if case == "missing" and name == FILES[0]:
                            continue
                        data = original.read(entry)
                        if (case, name) in (("payload", FILES[0]), ("manifest", "manifest.json")):
                            data = b"!" + data[1:]
                        altered.writestr(entry, data)
                    if case in ("../escape", "private.mov"):
                        altered.writestr(case, b"unapproved")
                self.refused("verify", forged, pin)
                self.refused("verify", forged, hashlib.sha256(forged.read_bytes()).hexdigest())

    def test_shared_writable_destination_is_not_a_staging_area(self):
        shared = self.base / "shared"
        shared.mkdir()
        shared.chmod(0o777)
        self.refused("seal", self.root, shared / "out.zip")
        self.assertEqual(list(shared.iterdir()), [])
