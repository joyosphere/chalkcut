"""Point-in-time offline comparison, not authority to load or execute either file."""
import _imp
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import stat
import sys


@dataclass(frozen=True)
class Release:
    """Caller-selected reference; never populated from the candidate installation."""
    revision: str
    os: str
    cpu: str
    abi: str
    root: Path
    decoder: Path
    decoder_sha256: str
    extension: Path
    extension_sha256: str  # Installed bytes, not a wheel archive digest.


def _matches_file(path: Path, root: Path, digest: str, *, executable: bool) -> bool:
    if not path.is_relative_to(root) or ".." in path.parts or path == root:
        return False
    # Open every ancestor as a directory, never following a symlink (including root).
    flags = os.O_RDONLY | os.O_NOFOLLOW
    with ExitStack() as stack:
        parent = os.open(path.anchor, flags | os.O_DIRECTORY)
        stack.callback(os.close, parent)
        for part in path.parts[1:-1]:
            parent = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
            stack.callback(os.close, parent)
        if not stat.S_ISREG(os.stat(path.name, dir_fd=parent, follow_symlinks=False).st_mode):
            return False
        fd = os.open(path.name, flags | os.O_NONBLOCK, dir_fd=parent)
        stack.callback(os.close, fd)
        opened = os.fstat(fd)
        mode = opened.st_mode
        if not stat.S_ISREG(mode) or not mode & 0o444:
            return False
        if executable:
            # Kernel permission check only, not proof of loadability or future access.
            if hasattr(os, "O_EXEC"):
                probe = os.open(path.name, os.O_EXEC | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                stack.callback(os.close, probe)
                if not os.path.samestat(opened, os.fstat(probe)):
                    return False
            elif sys.platform == "linux" and os.access in os.supports_effective_ids:
                # Requires the host's procfs: this alias follows our still-open fd.
                alias = f"/proc/self/fd/{fd}"
                if not os.path.samestat(opened, os.stat(alias)) or not os.access(
                        alias, os.X_OK, effective_ids=True):
                    return False
            else:
                return False  # No supported descriptor-bound permission check.
        sha = hashlib.sha256()
        while chunk := os.read(fd, 1 << 20):
            sha.update(chunk)
        return sha.hexdigest() == digest


def matches(release: Release) -> bool:
    """Both pins must match. No discovery, activation, or reusable file handle."""
    suffix = _imp.extension_suffixes()[0]  # Running interpreter, not an install manifest.
    if (sys.implementation.name != "cpython" or not suffix.endswith(".so")
            or (release.os, release.cpu, release.abi) !=
               (sys.platform, os.uname().machine, suffix[1:-3])
            or not re.fullmatch(r"[0-9a-f]{40}", release.revision)
            or not release.root.is_absolute() or ".." in release.root.parts
            or release.extension.name != "_native_owner" + suffix):
        return False
    try:
        return (_matches_file(release.decoder, release.root, release.decoder_sha256, executable=True)
                and _matches_file(release.extension, release.root, release.extension_sha256, executable=False))
    except (OSError, ValueError):
        return False
