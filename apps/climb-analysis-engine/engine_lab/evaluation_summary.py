"""Offline evaluation of reviewed labels and predicted cuts in original media time."""
from typing import NamedTuple

from .clip_evaluation import Match, _coverage, evaluate

_US_PER_HOUR = 3_600_000_000


class EvaluationSummary(NamedTuple):
    """Counts and matched boundary errors (early < 0, late > 0), in matcher order."""

    matches: tuple[Match, ...]
    missed: int
    false_positives: int
    unscored: int
    reviewed_negative_us: int
    reviewed_unobservable_us: int

    @property
    def false_positives_per_negative_hour(self) -> float | None:
        if self.reviewed_negative_us == 0:
            return None
        return self.false_positives * _US_PER_HOUR / self.reviewed_negative_us

    @property
    def matched(self) -> int:
        return len(self.matches)

    @property
    def reviewed_attempts(self) -> int:
        return self.matched + self.missed

    @property
    def predictions(self) -> int:
        return self.matched + self.false_positives + self.unscored


def _reviewed_duration_us(label_items, kind):
    """Duration of explicitly labeled time for one interval kind; called after EL1 validation."""
    by_source = {}
    for _, entry in label_items:
        if entry["kind"] == kind:
            span = (entry["start_us"][0], entry["end_us"][0])
            by_source.setdefault(entry["media"], []).append(span)
    return sum(end - start for spans in by_source.values() for start, end in _coverage(spans))


def summarize(sources, label_items, cuts, *, start_tolerance_us, end_tolerance_us) -> EvaluationSummary:
    """Score and measure the same reviewed labels; never treat gaps as negatives.

    Overlapping and abutting no_climb intervals on one source form a union.
    EL1 rejects a no_climb interval overlapping a different kind on that source.
    """
    labels = tuple(label_items)
    # Exhaust both input streams before validation; neither can then change the labels mid-score.
    cuts = tuple(cuts)
    scores = evaluate(sources, labels, cuts, start_tolerance_us=start_tolerance_us,
                      end_tolerance_us=end_tolerance_us).values()
    return EvaluationSummary(
        tuple(match for score in scores for match in score.matches),
        sum(len(score.missed) for score in scores),
        sum(len(score.reviewed_negative) for score in scores),
        sum(len(score.unscored) for score in scores),
        _reviewed_duration_us(labels, "no_climb"),
        _reviewed_duration_us(labels, "unobservable"),
    )
