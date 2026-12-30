"""Read-only wiring checks for trusted synthetic fixtures, not a security sandbox.

The caller supplies an existing temporary parent it controls and the actual Lab
temp base. It keeps paths and temp configuration stable between check and use.
No ownership, cross-process locking, or physical-volume isolation is implied.
"""
from pathlib import Path
from stat import S_ISDIR
from unicodedata import normalize


def _portable_key(path):
    # Decompose and reorder combining marks before folding (notably U+0345).
    return normalize("NFD", normalize("NFD", str(path)).casefold())


def _same_root(left, right):
    try:
        if left.samefile(right):
            return True
    except FileNotFoundError:
        pass  # A not-yet-created root still needs the portable alias check.
    return _portable_key(left) == _portable_key(right)


def check_lab_temp(field_root, lab_temp):
    """Repeat before internal evaluate, using its current temp base."""
    field = Path(field_root).resolve()
    temp = Path(lab_temp).resolve()
    if any(_same_root(field, ancestor) for ancestor in (temp, *temp.parents)):
        raise ValueError("internal Lab temp root must be outside Field")


def validate_roots(parent, field_root, revision_root, *, lab_temp):
    """Before allocation, return the resolved (Field, revision) sibling paths."""
    trusted = Path(parent).resolve()
    if not trusted.is_dir():
        raise ValueError("expected an existing trusted root parent")
    field, revision = Path(field_root).resolve(), Path(revision_root).resolve()
    if field.parent != trusted or revision.parent != trusted or trusted in (field, revision):
        raise ValueError("expected sibling roots directly under the trusted parent")
    if _same_root(field, revision):
        raise ValueError("Field and revision refer to the same root")
    for root in (field, revision):
        try:
            mode = root.stat().st_mode
        except FileNotFoundError:
            continue
        if not S_ISDIR(mode):
            raise ValueError("expected a directory root")
    check_lab_temp(field, lab_temp)
    return field, revision
