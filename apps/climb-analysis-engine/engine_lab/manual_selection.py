"""Process-local operator rehearsal with optional shared input admission. No media I/O.

The scene is 35 black frames at 10 Hz. The oracle and the tag-to-subject
mapping are fictional. This exercises selection, not climbing accuracy.
"""
from dataclasses import dataclass, replace
from datetime import date
from tempfile import TemporaryDirectory
from threading import Lock
from types import SimpleNamespace
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from studio.input_release import InputSource

from studio.library import marker_for
from .clip_evaluation import Cut
from .dataset import DatasetRevision
from .ownership_evaluation import OwnershipSummary, evaluate_ownership
from .run_manifest import export


class Comparison(NamedTuple):
    history: bytes
    cuts: tuple
    owners: tuple
    ownership: OwnershipSummary


class RevisionComparison(NamedTuple):
    baseline: Comparison
    candidate: Comparison

    @property
    def history(self):
        return self.candidate.history

    @property
    def ownership(self):
        return self.candidate.ownership


# Coordinates of the single fictional scene that _execute can actually replay.
_SCENE = dict(session="101", parent_source="201", split="dev", blind=False,
              first_us=0, last_us=3_400_000, root_id="301")


def _synthetic_labels(store):
    source = dict(_SCENE, research_allowed=True, purpose="engine_evaluation", until="2099-12-31")
    label = dict(media="401", kind="attempt", start_us=[0, 0], end_us=[3_000_000, 3_000_000],
                 human_reviewed=True, reviewer="501", prediction_seen=False,
                 ownership="confirmed", owner="81")
    return store.append({"401": source}, {"601": label})


def _correction_expiry(store, manifest):
    sources, labels = manifest["sources"], manifest["labels"]
    src = sources.get("401", {})
    if sources.keys() != {"401"} or any(src.get(k) != v for k, v in _SCENE.items()):
        raise ValueError("expected the EL7 synthetic source and clock")
    if (manifest["parent"] is None or labels.keys() != {"601"}
            or "601" not in store.load(manifest["parent"])["labels"]
            or labels["601"]["kind"] != "attempt"):
        raise ValueError("expected a correction of the synthetic attempt")
    until = date.fromisoformat(src["until"])
    if labels["601"]["prediction_seen"] or until < date.today():
        raise ValueError("expected independent labels and current permission")
    return until


def _execute(field, media):
    import numpy as np

    tags = {1: "81", 2: "82"}
    samples, cuts, owners = [], [], []
    observed = {}
    for i in range(35):
        t = i / 10
        observed[t] = i * 100_000
        _, row = field.step(np.zeros((64, 64, 3), dtype=np.uint8), t)
        if row["t"] != t:
            raise ValueError("unexpected synthetic frame time")
        flags = {k: row[k] for k in ("person", "ambiguous", "marker_conflict", "track_conflict")}
        if any(type(v) is not bool for v in flags.values()):
            raise ValueError("incomplete synthetic ownership evidence")
        samples.append(SimpleNamespace(t=t, row=dict(flags, marker=row["marker"])))
        if (cut := row["cut"]) is not None:
            ident = str(len(cuts) + 1)
            cuts.append(Cut(ident, media, observed[cut["takeoff"]], observed[cut["end"]]))
            tag = marker_for(samples, cut["takeoff"], cut["end"], tags)
            owners.append((ident, tags.get(tag)))
    return tuple(cuts), tuple(owners)


@dataclass(frozen=True)
class _Selection:
    source: "InputSource"
    digest: str | None = None
    revision: str | None = None
    until: date | None = None

    def check_permission(self):
        if self.until is not None and self.until < date.today():
            raise ValueError("research permission expired")

    def create(self):
        self.check_permission()
        field = self.source.create()
        if self.digest is not None and field.input_sha256 != self.digest:
            raise RuntimeError("Field input differs from the captured release")
        self.check_permission()
        return field


class SyntheticLab:
    def __init__(self, baseline_pin, *, field_shared=False):
        from studio.input_release import select_release
        self._writer = Lock()
        self._admission = Lock()
        self._field_shared = field_shared
        source = select_release(baseline_pin)
        baseline = source.create()
        self._active = _Selection(source, baseline.input_sha256 if field_shared else None)
        self._previous = self._pending = None

    def admit_input(self) -> "InputSource":
        if not self._field_shared:
            raise ValueError("Field admission requires explicit shared mode")
        with self._admission:
            active = self._active
            active.check_permission()
            return replace(active.source, create=active.create)

    def open_session(self):
        with self._admission:
            active = self._active
        return active.create()

    def evaluate(self, candidate_pin):
        with self._writer:
            self._pending = None
            with TemporaryDirectory() as tmp:
                store = DatasetRevision(tmp)
                return self._compare(candidate_pin, store, _synthetic_labels(store), external=False)

    def evaluate_revision(self, candidate_pin, root, revision):
        """Replay the EL7 scene against one correction in a trusted synthetic store.

        EL1 review and permission fields are fixture attestations, not proof of
        human review. This API accepts no prediction, release digest or history.
        """
        with self._writer:
            self._pending = None
            return self._compare(candidate_pin, DatasetRevision(root), revision, external=True)

    def _compare(self, candidate_pin, store, revision, *, external):
        from studio.input_release import select_release
        manifest = store.load(revision)
        sources, labels = manifest["sources"], manifest["labels"]
        until = _correction_expiry(store, manifest) if external else None

        source = select_release(candidate_pin)
        baseline, candidate = self.open_session(), source.create()
        reference, reference_owners = _execute(baseline, "401")
        cuts, owners = _execute(candidate, "401")
        policy = dict(start_tolerance_us=0, end_tolerance_us=0)
        raw = export(store, revision, baseline=(baseline.input_sha256, reference),
                     candidate=(candidate.input_sha256, cuts), **policy)
        # EL4 consumes v1 source fields; EL1 already verified any v2 split groups.
        scoring_sources = {k: {f: v for f, v in src.items() if f != "groups"} for k, src in sources.items()}

        def result(cuts, owners):
            score = evaluate_ownership(scoring_sources, labels.items(), cuts, owners, **policy)
            return Comparison(raw, cuts, owners, score)

        run = result(cuts, owners)
        if external:
            run = RevisionComparison(result(reference, reference_owners), run)
        selection = (_Selection(source, candidate.input_sha256, revision if external else None, until)
                     if self._field_shared else _Selection(source))
        self._pending = (run, selection, until)
        return run

    def select(self, run):
        with self._writer:
            if self._pending is None or self._pending[0] is not run:
                raise ValueError("expected the current locally executed comparison")
            _, selection, until = self._pending
            if self._field_shared and selection.revision is None:
                raise ValueError("Field selection requires an external correction")
            if until is not None and until < date.today():
                raise ValueError("research permission expired")
            score = run.ownership
            if (score.wrong_owner_veto or not score.verified_assignments
                    or score.verified_assignments != score.predictions):
                raise ValueError("wrong or unverified synthetic ownership")
            self._install(selection, previous=self._active)

    def rollback(self):
        with self._writer:
            if self._previous is None:
                raise ValueError("nothing to roll back")
            self._install(self._previous, previous=None)

    def _install(self, target, *, previous):
        # Only the writer reaches here. Never hold up admissions during engine creation.
        target.create()
        with self._admission:
            target.check_permission()
            self._active, self._previous, self._pending = target, previous, None
