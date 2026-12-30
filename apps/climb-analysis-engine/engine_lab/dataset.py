"""Content-addressed local label manifests; source IDs are not media locators."""
from datetime import date
import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile


def _encode(manifest):
    return json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("ascii")


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _fields(record, names):
    _require(type(record) is dict and record.keys() == set(names.split()), "unexpected fields")


def _local_id(value):
    _require(type(value) is str and re.fullmatch("[1-9][0-9]{0,15}", value), "local pseudonym")


_HOLDOUT_AXES = ("site_wall", "device", "person")


def _check_axis_groups(evidence, axes, groups, split):
    _require(type(evidence) is dict and set(axes) <= evidence.keys() <= set(_HOLDOUT_AXES),
             "missing or unknown axis evidence")
    for axis, ids in evidence.items():
        _require(type(ids) is list and ids, "missing group IDs")
        for pseudonym in ids:
            _local_id(pseudonym)
            if axis in axes:
                _require(groups.setdefault((axis, pseudonym), split) == split, "shared group crosses splits")
        _require(len(ids) == len(set(ids)), "duplicate group ID")


def _validate_sources(sources, recording, axes):
    groups = {}
    for media, src in sources.items():
        fields = "session parent_source split blind first_us last_us research_allowed purpose until root_id"
        _fields(src, fields if axes is None else fields + " groups")
        for value in (media, src["session"], src["parent_source"], src["root_id"]):
            _local_id(value)
        _require(src["research_allowed"] is True and src["purpose"] == "engine_evaluation", "permission")
        split = src["split"]
        _require(split in ("train", "dev", "holdout"), "unknown split")
        _require(type(src["blind"]) is bool and (not src["blind"] or split == "holdout"), "blind assignment")
        for group in (("source", media), ("source", src["parent_source"]), ("session", src["session"])):
            _require(groups.setdefault(group, split) == split, "shared group crosses splits")
            _require(group[1] not in ("1705", "1713", "1716", "1720") or split == "dev", "dev landmark")
        if axes is not None:
            _check_axis_groups(src["groups"], axes, groups, split)
        first, last = src["first_us"], src["last_us"]
        _require(type(first) is int and type(last) is int and first < last, "original media range")
        until = src["until"]
        _require(type(until) is str and date.fromisoformat(until).isoformat() == until, "expiry date")
        _require(not recording or date.fromisoformat(until) >= date.today(), "permission expired")


def _validate_labels(labels, sources):
    spans = {}
    for key, entry in labels.items():
        _fields(entry, "media kind start_us end_us human_reviewed reviewer prediction_seen ownership owner")
        for value in (key, entry["media"], entry["reviewer"]):
            _local_id(value)
        _require(entry["media"] in sources, "unknown media")
        _require(entry["human_reviewed"] is True and type(entry["prediction_seen"]) is bool, "review")
        src = sources[entry["media"]]
        _require(not entry["prediction_seen"] or not src["blind"], "exposed blind label")
        start, end = entry["start_us"], entry["end_us"]
        for window in (start, end):
            _require(type(window) is list and len(window) == 2 and
                    all(type(t) is int for t in window), "integer microsecond window")
        _require(src["first_us"] <= start[0] <= start[1] < end[0] <= end[1] <= src["last_us"],
                "unordered or out-of-range original time")
        if entry["kind"] != "attempt":
            _require(entry["kind"] in ("no_climb", "unlabeled", "unobservable", "occluded",
                                      "unidentifiable"), "label kind")
            _require(start[0] == start[1] and end[0] == end[1], "explicit interval required")
        spans.setdefault(entry["media"], []).append((start[0], end[1], entry["kind"] == "no_climb"))
        if entry["ownership"] == "confirmed":
            _local_id(entry["owner"])
        else:
            _require(entry["ownership"] == "unknown" and entry["owner"] is None, "unknown owner")

    for intervals in spans.values():
        # Half-open spans may touch. Complete negatives cannot overlap another kind.
        latest_end = {}
        for start, end, negative in sorted(intervals):
            _require(start >= latest_end.get(not negative, start), "conflicting complete negative")
            latest_end[negative] = max(end, latest_end.get(negative, end))


def _validate(manifest, *, recording=False):
    _require(type(manifest) is dict and type(manifest.get("schema")) is int
             and manifest["schema"] in (1, 2), "schema version")
    v2 = manifest["schema"] == 2
    _fields(manifest, "schema parent sources labels" + (" holdout_axes" if v2 else ""))
    axes = manifest.get("holdout_axes")
    if v2:
        _require(type(axes) is list and all(a in _HOLDOUT_AXES for a in axes)
                 and len(axes) == len(set(axes)), "invalid holdout axes")
    sources, labels = manifest["sources"], manifest["labels"]
    _require(type(sources) is dict and type(labels) is dict, "source and label maps")
    _validate_sources(sources, recording, axes)
    _validate_labels(labels, sources)


def _check_correction(child, parent):
    if parent["schema"] == 2:
        _require(child.get("holdout_axes") == parent["holdout_axes"], "holdout declaration changed")
    for key, before in parent["sources"].items():
        after = child["sources"].get(key)
        _require(after is not None and all(after[k] == before[k] for k in
                ("session", "parent_source", "split", "first_us", "last_us")), "source reassigned")
        if "groups" in before:
            _require(after["groups"] == before["groups"], "axis groups reassigned")
    for key, before in parent["labels"].items():
        after = child["labels"].get(key)
        _require(after is not None and after["media"] == before["media"], "label reassigned")
        _require(not before["prediction_seen"] or after["prediction_seen"], "exposure erased")


class DatasetRevision:
    """A trusted local directory; append publishes one canonical JSON export by digest."""

    def __init__(self, root):
        self.root = Path(root)

    def append(self, sources, labels, parent=None, *, holdout_axes=None):
        """Export a full snapshot; no parent starts an independent lineage.

        Omit holdout_axes for v1. A list selects v2: each source supplies groups
        mapping declared axes (and optionally other axes) to lists of local IDs.
        An empty declaration claims only the unconditional session/source separation.
        """
        manifest = dict(schema=1, sources=sources, labels=labels, parent=parent)
        if holdout_axes is not None:
            manifest.update(schema=2, holdout_axes=holdout_axes)
        _validate(manifest, recording=True)
        if parent is not None:
            _check_correction(manifest, self.load(parent))
        raw = _encode(manifest)
        digest = hashlib.sha256(raw).hexdigest()
        with NamedTemporaryFile(dir=self.root) as pending:
            pending.write(raw)
            pending.flush()
            try:
                os.link(pending.name, self.root / digest)
            except FileExistsError:
                self.load(digest)
        return digest

    def load(self, digest):
        """Verify this export and its ancestry; reading history does not renew research permission."""
        head = child = None
        while True:
            _require(isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest), "revision ID")
            raw = (self.root / digest).read_bytes()
            _require(hashlib.sha256(raw).hexdigest() == digest, "revision digest mismatch")
            manifest = json.loads(raw)
            _validate(manifest)
            _require(_encode(manifest) == raw, "noncanonical manifest")
            head = head or manifest
            if child is not None:
                _check_correction(child, manifest)
            child = manifest
            digest = manifest["parent"]
            if digest is None:
                return head
