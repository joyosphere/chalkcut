"""Source-local diagnostics alongside the canonical one-to-one timing score."""
from collections import defaultdict
from typing import NamedTuple

from .clip_evaluation import Score, evaluate


class Component(NamedTuple):
    attempt_ids: tuple[str, ...]
    cut_ids: tuple[str, ...]


class EventTopology(NamedTuple):
    """Each tuple counts events by component, not edges. Isolated nodes and 1:1 pairs are omitted."""

    score: Score
    splits: tuple[Component, ...]
    merges: tuple[Component, ...]
    ambiguous: tuple[Component, ...]


def _components(attempts, cuts):
    # Tag the two ID spaces: a cut and an attempt may have the same local ID.
    neighbors = defaultdict(set)
    for key, entry in attempts.items():
        start, end = entry["start_us"][1], entry["end_us"][0]
        for cut in cuts.values():
            if max(start, cut.start_us) < min(end, cut.end_us):
                a, c = ("attempt", key), ("cut", cut.id)
                neighbors[a].add(c)
                neighbors[c].add(a)

    seen = set()
    for root in neighbors:
        if root in seen:
            continue
        pending, component = [root], {root}
        while pending:
            new = neighbors[pending.pop()] - component
            pending.extend(new)
            component.update(new)
        seen.update(component)
        yield Component(tuple(sorted(key for side, key in component if side == "attempt")),
                        tuple(sorted(key for side, key in component if side == "cut")))


def _sequential(intervals):
    ordered = sorted(intervals)
    return all(left[1] <= right[0] for left, right in zip(ordered, ordered[1:]))


def _diagnose(score, attempts, cuts):
    splits, merges, ambiguous = [], [], []
    for component in _components(attempts, cuts):
        refs, outputs = component
        if len(refs) == len(outputs) == 1:
            continue
        if len(refs) == 1 and _sequential((cuts[k].start_us, cuts[k].end_us) for k in outputs):
            splits.append(component)
        elif len(outputs) == 1 and _sequential(
            (attempts[k]["start_us"][0], attempts[k]["end_us"][1]) for k in refs
        ):
            # Even the possible outer windows must be sequential to rule out concurrent climbs.
            merges.append(component)
        else:
            ambiguous.append(component)
    return EventTopology(score, tuple(sorted(splits)), tuple(sorted(merges)), tuple(sorted(ambiguous)))


def evaluate_topology(sources, label_items, cuts, *, start_tolerance_us, end_tolerance_us):
    """Link cuts to reviewed attempt cores [latest start, earliest end) on the same source.

    Even one microsecond of overlap creates an edge: these are timing patterns,
    not proof of a bad cut. Unknown time is not negative evidence. Tolerances
    affect only the accompanying one-to-one score, not these overlap diagnostics.
    """
    labels, cuts = tuple(label_items), tuple(cuts)
    scores = evaluate(sources, labels, cuts, start_tolerance_us=start_tolerance_us,
                      end_tolerance_us=end_tolerance_us)
    attempts_by_media = defaultdict(dict)
    cuts_by_media = defaultdict(dict)
    for key, entry in labels:
        if entry["kind"] == "attempt":
            attempts_by_media[entry["media"]][key] = entry
    for cut in cuts:
        cuts_by_media[cut.media][cut.id] = cut
    return {media: _diagnose(score, attempts_by_media[media], cuts_by_media[media])
            for media, score in scores.items()}
