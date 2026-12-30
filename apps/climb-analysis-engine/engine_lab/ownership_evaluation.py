"""Offline comparison of emitted owners with human-reviewed EL1 attempt owners."""
from typing import NamedTuple

from .clip_evaluation import evaluate
from .dataset import _local_id


class OwnershipSummary(NamedTuple):
    """Seven disjoint cut counts; their sum is the number of emitted cuts.

    verified_*: matched to a confirmed attempt owner; unknown_*: matched to an
    attempt with unknown owner; unmatched_*: no attempt reference (even in
    unobservable or reviewed negative time). Both *_assigned counts are
    unscored predictions. Only verified_correct + verified_wrong enter the
    wrong-owner rate. Missed attempts emit no cut and contribute to none.
    """

    verified_correct: int
    verified_wrong: int
    verified_withheld: int
    unknown_assigned: int
    unknown_withheld: int
    unmatched_assigned: int
    unmatched_withheld: int

    @property
    def predictions(self) -> int:
        return sum(self)

    @property
    def verified_assignments(self) -> int:
        return self.verified_correct + self.verified_wrong

    @property
    def wrong_owner_rate(self) -> float | None:
        if not self.verified_assignments:
            return None
        return self.verified_wrong / self.verified_assignments

    @property
    def wrong_owner_veto(self) -> bool:
        """False means no wrong owner observed, not a pass or a promotion."""
        return self.verified_wrong > 0


def _read_owners(owner_items):
    owners = {}
    for pair in owner_items:
        if type(pair) not in (tuple, list) or len(pair) != 2:
            raise ValueError("expected cut-owner pair")
        cut_id, owner = pair
        _local_id(cut_id)
        if owner is not None:
            _local_id(owner)
        if cut_id in owners:
            raise ValueError("duplicate cut owner record")
        owners[cut_id] = owner
    return owners


def evaluate_ownership(sources, label_items, cuts, owner_items, *,
                       start_tolerance_us, end_tolerance_us) -> OwnershipSummary:
    """Score one (cut ID, local owner ID or None) pair per emitted cut.

    None explicitly withholds ownership. Missing, duplicate and extra records
    are invalid: missing telemetry is not evidence of a withheld assignment.
    """
    labels = tuple(label_items)
    cuts = tuple(cuts)
    owners = _read_owners(owner_items)
    scores = evaluate(sources, labels, cuts, start_tolerance_us=start_tolerance_us,
                      end_tolerance_us=end_tolerance_us)
    cut_ids = {c.id for c in cuts}
    if owners.keys() - cut_ids:
        raise ValueError("unknown cut in owner records")
    if cut_ids - owners.keys():
        raise ValueError("missing cut owner record")
    references = dict(labels)
    correct = wrong = verified_withheld = 0
    unknown_assigned = unknown_withheld = 0
    unmatched_assigned = unmatched_withheld = 0
    for score in scores.values():
        for match in score.matches:
            owner = owners[match.cut_id]
            reference = references[match.attempt_id]
            if reference["ownership"] == "unknown":
                if owner is None:
                    unknown_withheld += 1
                else:
                    unknown_assigned += 1
            elif owner is None:
                verified_withheld += 1
            elif owner == reference["owner"]:
                correct += 1
            else:
                wrong += 1
        for cut_id in score.reviewed_negative + score.unscored:
            if owners[cut_id] is None:
                unmatched_withheld += 1
            else:
                unmatched_assigned += 1
    return OwnershipSummary(correct, wrong, verified_withheld, unknown_assigned, unknown_withheld,
                            unmatched_assigned, unmatched_withheld)
