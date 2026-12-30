"""Locate one-sided prediction coverage for review, not timing or accuracy scores."""
from collections import defaultdict

from .run_manifest import restore
from .sync_read import seek


def disagreement_intervals(store, raw, expected_id, media, *, baseline=None, candidate=None):
    """Return maximal (start_us, end_us, role) spans on this original media clock.

    Ends are exclusive. None means a role's full cuts were unavailable; ()
    means both were verified and no instant had one-sided prediction coverage.
    """
    run = restore(raw, expected_id)
    source = store.load(run["revision"])["sources"].get(media)
    if source is None:
        raise ValueError("unknown media in run revision")
    # Sweep the same snapshots checked by seek, not caller-owned mutable lists.
    baseline = tuple(baseline) if isinstance(baseline, (list, tuple)) else baseline
    candidate = tuple(candidate) if isinstance(candidate, (list, tuple)) else candidate
    seek(store, raw, expected_id, media, source["first_us"], baseline=baseline, candidate=candidate)
    if baseline is None or candidate is None:
        return None
    events = defaultdict(lambda: [0, 0])
    for side, cuts in enumerate((baseline, candidate)):
        for cut in cuts:
            if cut.media == media:
                events[cut.start_us][side] += 1
                events[cut.end_us][side] -= 1

    counts = [0, 0]
    spans = []
    role = None
    for t, delta in sorted(events.items()):
        counts[0] += delta[0]
        counts[1] += delta[1]
        next_role = None
        if bool(counts[0]) != bool(counts[1]):
            next_role = "baseline" if counts[0] else "candidate"
        if role != next_role:
            if role is not None:
                spans.append((start, t, role))
            start, role = t, next_role
    return tuple(spans)
