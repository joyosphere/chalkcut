"""Point-in-time comparison only; neither loads nor launches the installed files."""
from pathlib import Path

from . import _mov_precheck
from ._mov_release_record import _verified_record


def matches(raw: bytes, *, expected_digest: str, expected_target: tuple[str, str, str],
            expected_revision: str) -> bool:
    record = _verified_record(raw, expected_digest=expected_digest, expected_target=expected_target,
                              expected_revision=expected_revision)
    if record is None:
        return False
    release = _mov_precheck.Release(
        revision=record["revision"], os=record["os"], cpu=record["cpu"], abi=record["abi"],
        root=Path(record["root"]), decoder=Path(record["decoder"]),
        decoder_sha256=record["decoder_sha256"], extension=Path(record["extension"]),
        extension_sha256=record["extension_sha256"],
    )
    return _mov_precheck.matches(release)
