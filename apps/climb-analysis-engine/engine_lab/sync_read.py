"""Read synchronized predicted cut membership, not frame observations or decisions."""
from datetime import date
from hashlib import sha256

from .clip_evaluation import Cut
from .dataset import _encode
from .run_manifest import restore


def _active(run, role, cuts, media, at_us):
    if cuts is None:
        return None
    if not isinstance(cuts, (tuple, list)) or any(type(c) is not Cut for c in cuts):
        raise ValueError(f"{role} cuts: expected retained list or tuple of Cuts")
    ordered = sorted(cuts)
    # v1 pins the entire sorted cut list, including cuts for other media.
    digest = sha256(_encode([cut._asdict() for cut in ordered])).hexdigest()
    if digest != run[role]["cuts"]:
        raise ValueError(f"{role} cuts: digest mismatch")
    return tuple(c.id for c in ordered if c.media == media and c.start_us <= at_us < c.end_us)


def seek(store, raw, expected_id, media, at_us, *, baseline=None, candidate=None):
    """Return (baseline IDs, candidate IDs) at an original integer microsecond.

    Supply each independently retained full list of Cuts, or omit it for None
    (unavailable). An empty tuple means no cut covers this instant, not that no
    person climbed. The revision's last timestamp is queryable; cut ends are
    exclusive. v1 alone contains no timeline to interpolate or replay.
    """
    run = restore(raw, expected_id)
    source = store.load(run["revision"])["sources"].get(media)
    if source is None:
        raise ValueError("unknown media in run revision")
    if date.fromisoformat(source["until"]) < date.today():
        raise ValueError("research permission expired")
    if type(at_us) is not int or not source["first_us"] <= at_us <= source["last_us"]:
        raise ValueError("expected integer original time in source range")
    return (_active(run, "baseline", baseline, media, at_us),
            _active(run, "candidate", candidate, media, at_us))
