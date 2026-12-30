"""In-memory field feedback; no media access, persistence or implicit research handoff."""
from dataclasses import InitVar, dataclass
from datetime import date
import re


def _local_id(value):
    if type(value) is not str or not re.fullmatch(r"[1-9][0-9]{0,15}", value):
        raise ValueError("expected local pseudonym")


def _check_observation(kind, start_us, end_us, prediction_seen):
    if kind not in ("attempt", "no_climb", "unlabeled", "unobservable", "occluded", "unidentifiable"):
        raise ValueError("unknown label kind")
    if type(start_us) is not int or type(end_us) is not int or start_us >= end_us:
        raise ValueError("expected ordered original microseconds")
    if type(prediction_seen) is not bool:
        raise ValueError("prediction exposure required")


@dataclass(frozen=True)
class Draft:
    media: str
    kind: str
    start_us: int
    end_us: int
    prediction_seen: bool

    def __post_init__(self):
        _local_id(self.media)
        _check_observation(self.kind, self.start_us, self.end_us, self.prediction_seen)


@dataclass(frozen=True)
class _Reviewed:
    draft: Draft
    reviewer: str
    kind: str
    start_us: int
    end_us: int
    reviewer_seen: bool
    human_reviewed: InitVar[bool] = False

    def __new__(cls, *values, **changes):
        # dataclasses.replace rebuilds via keyword fields, even with a fresh attestation.
        if changes:
            raise ValueError("reviewed revisions cannot be replaced")
        return super().__new__(cls)

    def __post_init__(self, human_reviewed):
        if human_reviewed is not True:
            raise ValueError("human review of a field draft required")
        self.validate()

    def validate(self):
        if type(self.draft) is not Draft:
            raise ValueError("expected field draft")
        _local_id(self.draft.media)
        _check_observation(self.draft.kind, self.draft.start_us, self.draft.end_us, self.draft.prediction_seen)
        _local_id(self.reviewer)
        _check_observation(self.kind, self.start_us, self.end_us, self.reviewer_seen)

    @property
    def prediction_seen(self):
        return self.draft.prediction_seen or self.reviewer_seen


def review(draft, *, human_reviewed, reviewer, kind, start_us, end_us, prediction_seen):
    """Record a trusted caller's human attestation; never infer review from a draft."""
    return _Reviewed(draft, reviewer, kind, start_us, end_us, prediction_seen, human_reviewed)


def research_label(revision, *, root_id, permission=None):
    """Prepare one metadata row for a trusted caller's designated research root."""
    if type(revision) is not _Reviewed:
        raise ValueError("reviewed revision required")
    revision.validate()
    _local_id(root_id)
    if (type(permission) is not dict or
            permission.keys() != {"media", "research_allowed", "purpose", "until", "root_id"} or
            permission["research_allowed"] is not True or permission["purpose"] != "engine_evaluation" or
            permission["root_id"] != root_id or permission["media"] != revision.draft.media):
        raise ValueError("matching research permission required")
    until = permission["until"]
    if type(until) is not str or (expiry := date.fromisoformat(until)).isoformat() != until or expiry < date.today():
        raise ValueError("invalid or expired research permission")
    return dict(media=revision.draft.media, kind=revision.kind, human_reviewed=True, reviewer=revision.reviewer,
                start_us=[revision.start_us, revision.start_us], end_us=[revision.end_us, revision.end_us],
                prediction_seen=revision.prediction_seen, ownership="unknown", owner=None)
