"""Offline EL1 timing comparisons. No media, owner inference or promotion decision."""
from bisect import bisect_right
from typing import NamedTuple

from .dataset import _local_id, _validate


class Cut(NamedTuple):
    id: str
    media: str
    start_us: int
    end_us: int


class Match(NamedTuple):
    cut_id: str
    attempt_id: str
    start_error_us: int
    end_error_us: int


class Score(NamedTuple):
    matches: tuple[Match, ...]
    missed: tuple[str, ...]
    reviewed_negative: tuple[str, ...]
    unscored: tuple[str, ...]


def _assignment(costs):
    """Rectangular Hungarian assignment. Column 0 seeds each alternating path."""
    n, m = len(costs), len(costs[0])
    u, v = [0] * (n + 1), [0] * (m + 1)  # row and column potentials
    owner, parent = [0] * (m + 1), [0] * (m + 1)
    for row in range(1, n + 1):
        owner[0], col = row, 0
        slack = [float("inf")] * (m + 1)
        used = set()
        while owner[col]:
            used.add(col)
            i = owner[col]
            next_col = 0
            for j in range(1, m + 1):
                if j in used:
                    continue
                reduced = costs[i - 1][j - 1] - u[i] - v[j]
                if reduced < slack[j]:
                    slack[j], parent[j] = reduced, col
                if slack[j] < slack[next_col]:
                    next_col = j
            delta = slack[next_col]
            for j in range(m + 1):
                if j in used:
                    u[owner[j]] += delta
                    v[j] -= delta
                else:
                    slack[j] -= delta
            col = next_col
        while col:
            prev = parent[col]
            owner[col], col = owner[prev], prev
    return {row - 1: j - 1 for j, row in enumerate(owner[1:], 1) if row}


def _error(value, window):
    return value - min(max(value, window[0]), window[1])


def _match(cuts, attempts, start_tol, end_tol):
    n, m = len(cuts), len(attempts)
    if not n or not m:
        return ()
    if max(n, m) > 128:
        raise ValueError("per-source assignment limit: 128 cuts and 128 attempts")
    # One dummy costs more than all eligible timing errors combined.
    dummy = min(n, m) * (start_tol + end_tol) + 1
    # Low digits encode label rank per sorted cut, unmatched last; no carries.
    radix = m + 1
    scale = radix ** n
    costs, eligible = [], {}
    for i, cut in enumerate(cuts):
        place = radix ** (n - i - 1)
        row = []
        for j, (key, entry) in enumerate(attempts):
            a = _error(cut.start_us, entry["start_us"])
            b = _error(cut.end_us, entry["end_us"])
            cost = 2 * dummy
            if abs(a) <= start_tol and abs(b) <= end_tol:
                eligible[i, j] = Match(cut.id, key, a, b)
                cost = abs(a) + abs(b)
            row.append(cost * scale + j * place)
        costs.append(row + [dummy * scale + m * place] * n)
    assignment = _assignment(costs)
    return tuple(eligible[i, j] for i, j in sorted(assignment.items()) if (i, j) in eligible)


def _coverage(spans):
    merged = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def evaluate(sources, label_items, cuts, *, start_tolerance_us, end_tolerance_us):
    """Take EL1 sources, labels.items() and Cut records; return Score per source.

    Use original microseconds; a boundary inside its inclusive window has zero
    error. Among maximum-size, minimum-error matches, minimize the sequence of
    label IDs in lexical cut-ID order (unmatched sorts last). Nonempty assignment
    is capped at 128 per side before allocating O(n*(m+n)) cells; O(n²*(m+n)) time.
    A reviewed negative needs the entire half-open cut in the union of no_climb
    spans. EL1 rejects conflicting negatives; unknown time cannot fill a gap.
    Aggregate rates, split/merge and misassigned-owner blocking belong to EL4b.
    """
    if any(type(t) is not int or t < 0 for t in (start_tolerance_us, end_tolerance_us)):
        raise ValueError("expected nonnegative integer tolerances")
    labels = {}
    for key, entry in label_items:
        _local_id(key)
        if key in labels:
            raise ValueError("duplicate label ID")
        labels[key] = entry
    _validate(dict(schema=1, parent=None, sources=sources, labels=labels))
    attempts, negatives, predictions = ({s: [] for s in sources} for _ in range(3))
    for key, entry in sorted(labels.items()):
        if entry["kind"] == "attempt":
            attempts[entry["media"]].append((key, entry))
        elif entry["kind"] == "no_climb":
            negatives[entry["media"]].append((entry["start_us"][0], entry["end_us"][0]))
    seen = set()
    for cut in cuts:
        if type(cut) is not Cut:
            raise ValueError("expected Cut record")
        _local_id(cut.id)
        _local_id(cut.media)
        if cut.id in seen or cut.media not in sources:
            raise ValueError("duplicate cut ID or unknown media")
        source = sources[cut.media]
        if (type(cut.start_us) is not int or type(cut.end_us) is not int
                or not source["first_us"] <= cut.start_us < cut.end_us <= source["last_us"]):
            raise ValueError("invalid original-media cut interval")
        predictions[cut.media].append(cut)
        seen.add(cut.id)

    scores = {}
    for media in sorted(sources):
        ordered = sorted(predictions[media])
        matches = _match(ordered, attempts[media], start_tolerance_us, end_tolerance_us)
        matched_cuts = {row.cut_id for row in matches}
        matched_labels = {row.attempt_id for row in matches}
        missed = tuple(k for k, _ in attempts[media] if k not in matched_labels)
        coverage = _coverage(negatives[media])
        negative, unscored = [], []
        for cut in ordered:
            if cut.id not in matched_cuts:
                i = bisect_right(coverage, cut.start_us, key=lambda span: span[0]) - 1
                covered = i >= 0 and cut.end_us <= coverage[i][1]
                (negative if covered else unscored).append(cut.id)
        scores[media] = Score(matches, missed, tuple(negative), tuple(unscored))
    return scores
