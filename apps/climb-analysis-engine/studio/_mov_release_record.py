"""Offline comparison of a v1 UTF-8 JSON record. A match is not activation authority."""
from hashlib import sha256
import json
from pathlib import PurePosixPath
import re


_TARGET = ("os", "cpu", "abi")
_PINS = ("wheel_sha256", "extension_sha256", "decoder_sha256")
_FIELDS = {"version", "revision", "release_id", "dependency_manifest_id", "root",
           "decoder", "extension", *_TARGET, *_PINS}


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate record key")
    return fields


def matches(raw: bytes, *, expected_digest: str, expected_target: tuple[str, str, str],
            expected_revision: str) -> bool:
    """Compare caller-pinned bytes, OS/CPU/ABI and revision without inspecting the host."""
    return _verified_record(raw, expected_digest=expected_digest, expected_target=expected_target,
                            expected_revision=expected_revision) is not None


def _verified_record(raw: bytes, *, expected_digest: str, expected_target: tuple[str, str, str],
                     expected_revision: str) -> dict | None:
    if type(raw) is not bytes or sha256(raw).hexdigest() != expected_digest:
        return None
    try:
        record = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
    except (ValueError, RecursionError):
        return None
    if type(record) is not dict or record.keys() != _FIELDS:
        return None
    if type(record["version"]) is not int or record["version"] != 1:
        return None
    if not all(isinstance(record[k], str) and record[k].strip() for k in _FIELDS - {"version"}):
        return None
    if (tuple(record[k] for k in _TARGET) != expected_target
            or record["revision"] != expected_revision
            or not re.fullmatch(r"[0-9a-f]{40}", record["revision"])
            or not all(re.fullmatch(r"[0-9a-f]{64}", record[k]) for k in _PINS)):
        return None

    # Lexical locations only: no symlink resolution, filesystem access or ownership claim.
    paths = []
    for key in ("root", "decoder", "extension"):
        value = record[key]
        path = PurePosixPath(value)
        if (path.anchor != "/" or not path.parts[1:] or ".." in path.parts
                or "\x00" in value or str(path) != value):
            return None
        paths.append(path)
    root, decoder, extension = paths
    if (root not in decoder.parents or root not in extension.parents
            or decoder.is_relative_to(extension) or extension.is_relative_to(decoder)):
        return None
    return record
