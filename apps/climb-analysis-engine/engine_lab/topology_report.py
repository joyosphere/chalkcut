"""Report source-local event topology and reviewed-negative exposure."""
import argparse
from datetime import date
import json
from pathlib import Path

from .dataset import DatasetRevision
from .evaluation_summary import summarize
from .event_topology import evaluate_topology
from .workbench import _read_cuts


def _report(args):
    manifest = DatasetRevision(args.store).load(args.revision)
    if any(date.fromisoformat(s["until"]) < date.today() for s in manifest["sources"].values()):
        raise ValueError("research permission expired")
    labels = manifest["labels"].items()
    if any(row["prediction_seen"] for _, row in labels):
        raise ValueError("independent labels required: prediction_seen must be false")
    # DatasetRevision has verified v2 split groups; both scorers consume v1 source fields.
    sources = {key: {k: v for k, v in row.items() if k != "groups"}
               for key, row in manifest["sources"].items()}
    cuts = _read_cuts(args.cuts)
    tolerance = dict(start_tolerance_us=args.start_tolerance_us, end_tolerance_us=args.end_tolerance_us)
    events = evaluate_topology(sources, labels, cuts, **tolerance)
    summary = summarize(sources, labels, cuts, **tolerance)
    scores = [row.score for row in events.values()]
    if (tuple(m for score in scores for m in score.matches) != summary.matches
            or sum(len(s.missed) for s in scores) != summary.missed
            or sum(len(s.reviewed_negative) for s in scores) != summary.false_positives
            or sum(len(s.unscored) for s in scores) != summary.unscored):
        raise ValueError("inconsistent topology and evaluation scores")
    by_media = {media: {name: [component._asdict() for component in getattr(row, name)]
                        for name in ("splits", "merges", "ambiguous")} for media, row in events.items()}
    return dict(revision=args.revision, **tolerance, by_media=by_media,
                false_positives=summary.false_positives, reviewed_negative_us=summary.reviewed_negative_us,
                false_positives_per_negative_hour=summary.false_positives_per_negative_hour)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--cuts", type=Path, required=True)
    parser.add_argument("--start-tolerance-us", type=int, required=True)
    parser.add_argument("--end-tolerance-us", type=int, required=True)
    args = parser.parse_args()
    try:
        report = _report(args)
    except (ValueError, OSError, RecursionError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
