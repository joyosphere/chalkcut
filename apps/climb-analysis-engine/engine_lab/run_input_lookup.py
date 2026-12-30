"""Look up a historical aggregate for one currently verifiable Field input.

Example: lookup(run_bytes, retained_run_sha256, "candidate", approved_field_pin).
The operator supplies an independently retained run digest and commit:session pin.
A v1 comparison only records the exporter's declared release for each list of
cuts. Matching it to today's verified input does not establish which engine
produced those cuts. No frames are processed and no execution receipt is issued.
"""
from studio.input_release import select_release

from .run_manifest import restore


def lookup(raw: bytes, expected_id: str, role: str, input_pin: str) -> dict:
    """Return only the requested role's stored counts, never a provenance claim."""
    if role not in ("baseline", "candidate"):
        raise ValueError("expected a baseline or candidate role")
    side = restore(raw, expected_id)[role]
    field = select_release(input_pin).create()
    if field.input_sha256 != side["release"]:
        raise ValueError(f"{role} release differs from the verified Field input")
    return side["result"]
