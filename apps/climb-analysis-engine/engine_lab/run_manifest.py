"""Export and restore aggregate timing comparisons; never embed cuts, labels or media.

Both schemas use the EL4 timing matcher. Only v2 records reviewed unobservable
time. Release digests identify the caller's prediction producers, not a claim
that this module verified or ran either one.
Persist the bytes locally and keep sha256(raw).hexdigest() separately for restore.
"""
from datetime import date
from hashlib import sha256
import json
import re

from .dataset import _encode, _fields, _require
from .evaluation_summary import summarize

_METRICS_V1 = "matched missed false_positives unscored reviewed_negative_us"
_METRICS_BY_SCHEMA = {
    "chalkcut.timing-comparison.v1": _METRICS_V1,
    "chalkcut.timing-comparison.v2": _METRICS_V1 + " reviewed_unobservable_us",
}
_POLICY = "start_tolerance_us end_tolerance_us"


def _digest(value):
    _require(type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value), "expected SHA-256")


def export(store, revision, *, baseline, candidate, start_tolerance_us, end_tolerance_us, version=1):
    """Return canonical bytes (default v1); each side is a caller-pinned digest and Cuts."""
    _require(type(version) is int and version in (1, 2), "unsupported run version")
    schema = f"chalkcut.timing-comparison.v{version}"
    metrics = _METRICS_BY_SCHEMA[schema].split()
    labels = store.load(revision)
    if any(date.fromisoformat(s["until"]) < date.today() for s in labels["sources"].values()):
        raise ValueError("research permission expired")
    if any(row["prediction_seen"] for row in labels["labels"].values()):
        raise ValueError("independent labels required")
    sources = {key: {k: v for k, v in src.items() if k != "groups"}
               for key, src in labels["sources"].items()}
    policy = dict(start_tolerance_us=start_tolerance_us, end_tolerance_us=end_tolerance_us)
    run = dict(schema=schema, revision=revision, policy=policy)
    baseline_release, baseline_items = baseline
    candidate_release, candidate_items = candidate
    baseline_cuts = tuple(baseline_items)
    candidate_cuts = baseline_cuts if candidate_items is baseline_items else tuple(candidate_items)
    for role, release, cuts in (("baseline", baseline_release, baseline_cuts),
                                ("candidate", candidate_release, candidate_cuts)):
        _digest(release)
        score = summarize(sources, labels["labels"].items(), cuts, **policy)
        inputs = _encode([cut._asdict() for cut in sorted(cuts)])
        run[role] = dict(release=release, cuts=sha256(inputs).hexdigest(),
                         result={name: getattr(score, name) for name in metrics})
    _distinct(run)
    return _encode(run)


def _distinct(run):
    _require(run["baseline"]["release"] != run["candidate"]["release"], "expected distinct releases")


def _counts(row, fields):
    _fields(row, fields)
    _require(all(type(v) is int and v >= 0 for v in row.values()), "expected nonnegative integers")


def restore(raw, expected_id):
    """Load historical aggregate results from exported bytes and an independently retained SHA-256."""
    _digest(expected_id)
    _require(type(raw) is bytes and sha256(raw).hexdigest() == expected_id, "run digest mismatch")
    run = json.loads(raw)
    _fields(run, "schema revision policy baseline candidate")
    schema = run["schema"]
    _require(type(schema) is str and schema in _METRICS_BY_SCHEMA and _encode(run) == raw,
             "unsupported or noncanonical run")
    _digest(run["revision"])
    _counts(run["policy"], _POLICY)
    for role in ("baseline", "candidate"):
        row = run[role]
        _fields(row, "release cuts result")
        _digest(row["release"])
        _digest(row["cuts"])
        _counts(row["result"], _METRICS_BY_SCHEMA[schema])
    _distinct(run)
    return run
