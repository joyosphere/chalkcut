"""Score independent local predictions against a verified label revision."""
import argparse
from datetime import date
import json
from pathlib import Path
import sys

from .clip_evaluation import Cut
from .dataset import DatasetRevision
from .evaluation_summary import summarize
from .json_input import read_json
from .ownership_evaluation import evaluate_ownership


def _read_cuts(path):
    rows = read_json(path)
    if not isinstance(rows, list):
        raise ValueError("expected a JSON array of cuts")
    cuts = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict) or row.keys() != set(Cut._fields):
            raise ValueError(f"cut[{index}]: expected fields {', '.join(Cut._fields)}")
        cuts.append(Cut(**row))
    return cuts


def _group_outcomes(manifest, matches):
    if manifest["schema"] == 1:
        return None  # Group membership was not recorded.
    matched = {match.attempt_id for match in matches}
    by_media = {}
    for attempt_id, label in manifest["labels"].items():
        if label["kind"] == "attempt":
            counts = by_media.setdefault(label["media"], {"matched": 0, "missed": 0})
            counts["matched" if attempt_id in matched else "missed"] += 1

    by_split = {}
    for media, src in manifest["sources"].items():
        axes = by_split.setdefault(src["split"], {"site_wall": {}, "device": {}})
        for axis, groups in axes.items():
            for group in src["groups"].get(axis, ()):
                row = groups.setdefault(group, {"matched": 0, "missed": 0})
                for outcome, count in by_media.get(media, {}).items():
                    row[outcome] += count
    return {"holdout_axes": manifest["holdout_axes"], "by_split": by_split}


def main():
    if sys.argv[1:2] == ["verify-input"]:
        from studio.input_release import select_release

        parser = argparse.ArgumentParser(prog=f"{sys.argv[0]} verify-input",
                                         description="Verify a pinned Field input without processing frames.")
        parser.add_argument("pin", metavar="COMMIT:SESSION_SHA256")
        args = parser.parse_args(sys.argv[2:])
        try:
            field = select_release(args.pin).create()
        except (ValueError, OSError, RuntimeError) as exc:
            parser.error(str(exc))
        print(field.input_sha256)
        return

    parser = argparse.ArgumentParser(description=__doc__, epilog="See also: verify-input --help")
    parser.add_argument("--store", required=True, type=Path, help="trusted local revision directory")
    parser.add_argument("--revision", required=True, help="expected revision SHA-256")
    parser.add_argument("--cuts", required=True, type=Path, help="independent Cut JSON array")
    parser.add_argument("--owners", type=Path, help="optional JSON object mapping cut IDs to predicted owner IDs or null")
    parser.add_argument("--group-outcomes", action="store_true",
                        help="include matched and missed attempts by split, site_wall and device")
    parser.add_argument("--group-denominators", action="store_true",
                        help="include verified site_wall and device group denominator counts")
    parser.add_argument("--start-tolerance-us", required=True, type=int)
    parser.add_argument("--end-tolerance-us", required=True, type=int)
    args = parser.parse_args()
    try:
        manifest = DatasetRevision(args.store).load(args.revision)
        today = date.today()
        if any(date.fromisoformat(src["until"]) < today for src in manifest["sources"].values()):
            raise ValueError("research permission expired")
        if any(label["prediction_seen"] for label in manifest["labels"].values()):
            raise ValueError("independent labels required: prediction_seen must be false")
    except (ValueError, OSError, RecursionError) as exc:
        parser.error(f"revision: {exc}")
    # The timing scorer takes v1 source records. v2 split groups were verified on load.
    sources = {key: {k: v for k, v in src.items() if k != "groups"}
               for key, src in manifest["sources"].items()}
    tolerances = dict(start_tolerance_us=args.start_tolerance_us, end_tolerance_us=args.end_tolerance_us)
    labels = manifest["labels"].items()
    try:
        cuts = _read_cuts(args.cuts)
        score = summarize(sources, labels, cuts, **tolerances)
    except (ValueError, OSError, RecursionError) as exc:
        parser.error(f"cuts: {exc}")
    report = dict(revision=args.revision, **tolerances, matched=score.matched, **score._asdict())
    if args.group_outcomes:
        report["group_outcomes"] = _group_outcomes(manifest, score.matches)
    if args.group_denominators:
        denominators = {axis: {} for axis in ("site_wall", "device")}
        if manifest["schema"] == 2:
            attempts = {}
            for label in manifest["labels"].values():
                if label["kind"] == "attempt":
                    attempts[label["media"]] = attempts.get(label["media"], 0) + 1
            for media, src in manifest["sources"].items():
                for axis in denominators:
                    for group in src["groups"].get(axis, ()):
                        row = denominators[axis].setdefault(group, {"_parents": set(), "reviewed_attempts": 0})
                        row["_parents"].add(src["parent_source"])
                        row["reviewed_attempts"] += attempts.get(media, 0)
            for groups in denominators.values():
                for group, row in groups.items():
                    row["originals"] = len(row.pop("_parents"))
        report["group_denominators"] = denominators
    report["matches"] = [match._asdict() for match in score.matches]
    if args.owners is not None:
        try:
            owners = read_json(args.owners)
            if not isinstance(owners, dict):
                raise ValueError("expected a JSON object mapping cut IDs to owners")
            ownership = evaluate_ownership(sources, labels, cuts, owners.items(), **tolerances)
        except (ValueError, OSError, RecursionError) as exc:
            parser.error(f"owners: {exc}")
        report["ownership"] = dict(ownership._asdict(), predictions=ownership.predictions,
                                   verified_assignments=ownership.verified_assignments,
                                   wrong_owner_rate=ownership.wrong_owner_rate,
                                   wrong_owner_veto=ownership.wrong_owner_veto)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
