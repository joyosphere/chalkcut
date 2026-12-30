"""Real filesystem boundaries for trusted, synthetic-only storage."""
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unicodedata import normalize

from engine_lab._synthetic_roots import check_lab_temp, validate_roots


class SyntheticRootTests(unittest.TestCase):
    def setUp(self):
        self.outer = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.parent = self.outer / "trusted"
        self.parent.mkdir()
        self.field = self.parent / "field"
        self.revision = self.parent / "revision"
        self.revision.mkdir()
        (self.revision / "sentinel").write_bytes(b"fictional")

    def snapshot(self):
        return {p.relative_to(self.outer): (p.readlink() if p.is_symlink() else
                p.read_bytes() if p.is_file() else None) for p in self.outer.rglob("*")}

    def validate(self, field, revision, *, temp=None, parent=None):
        return validate_roots(parent or self.parent, field, revision,
                              lab_temp=temp or self.outer)

    def reject(self, field, revision, *, message="root", **kwargs):
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, message):
            self.validate(field, revision, **kwargs)
        self.assertEqual(self.snapshot(), before)

    def test_returns_resolved_siblings_without_allocating_missing_field(self):
        alias = self.outer / "link"
        alias.symlink_to(self.parent, target_is_directory=True)
        before = self.snapshot()
        result = self.validate(alias / "field", alias / "revision", parent=alias)
        self.assertEqual(result, (self.field, self.revision))
        self.assertEqual(self.snapshot(), before)

    def test_same_or_nested_or_non_sibling(self):
        alias = self.parent / "link"
        alias.symlink_to(self.revision, target_is_directory=True)
        for field, revision in ((self.field, self.field), (alias, self.revision),
                                (self.field, self.field / "child"),
                                (self.field / "child", self.field),
                                (self.field, self.revision / "child")):
            with self.subTest(field=field, revision=revision):
                self.reject(field, revision)

    def test_sibling_pair_outside_trusted_parent(self):
        alias = self.parent / "outside"
        alias.symlink_to(self.outer, target_is_directory=True)
        self.reject(alias / "a", alias / "b")

    def test_trusted_parent_must_exist_as_directory(self):
        for parent in (self.outer / "missing", self.revision / "sentinel"):
            with self.subTest(parent=parent):
                self.reject(parent / "a", parent / "b", parent=parent)

    def test_existing_storage_root_must_be_directory(self):
        entry = self.parent / "file"
        entry.write_bytes(b"not a directory")
        for roots in ((entry, self.revision), (self.field, entry)):
            with self.subTest(roots=roots):
                self.reject(*roots)

    def test_existing_inode_with_unrelated_names(self):
        # Directories cannot be hard-linked portably; distinguish the identity
        # rejection from the fallback non-directory rejection.
        self.field.write_bytes(b"shared inode")
        alias = self.parent / "other"
        os.link(self.field, alias)
        self.assertTrue(self.field.samefile(alias))
        self.reject(self.field, alias, message="same root")

    def test_missing_casefold_and_combining_aliases(self):
        for left, right in (("Café", "CAFE\u0301"), ("Straße", "STRASSE"),
                            ("\u1fb3\u0300", "\u03b1\u0300\u0345")):
            with self.subTest(left=left):
                self.reject(self.parent / left, self.parent / right)

    def test_existing_combining_alias_preserves_revision(self):
        field = self.parent / "\u1fb3\u0300"
        revision = self.parent / normalize("NFD", field.name)
        revision.mkdir()
        (revision / "sentinel").write_bytes(b"existing")
        if field.exists():
            self.assertTrue(field.samefile(revision))
        self.reject(field, revision)

    def test_lab_temp_checked_at_setup_and_again_before_evaluation(self):
        field = self.parent / "\u1fb3\u0300"
        alias = self.parent / normalize("NFD", field.name)
        link = self.outer / "link"
        link.symlink_to(field, target_is_directory=True)
        for temp in (field, alias / "missing", link / "deep" / "missing"):
            with self.subTest(temp=temp):
                self.reject(field, self.revision, temp=temp)
                self.assert_temp_rejected(field, temp)

    def assert_temp_rejected(self, field, temp):
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, "root"):
            check_lab_temp(field, temp)
        self.assertEqual(self.snapshot(), before)

    def test_rechecks_current_temp_without_reopening_either_root(self):
        self.assert_temp_rejected(self.field, self.field / "new-temp")
