"""Read saved predicted cuts at one original timestamp, without replaying frames or models."""
import argparse
import json
from pathlib import Path

from .dataset import DatasetRevision
from .sync_read import seek
from .workbench import _read_cuts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store", required=True, type=Path, help="trusted local revision directory")
    parser.add_argument("--run", required=True, type=Path, help="saved timing-comparison v1 bytes")
    parser.add_argument("--run-id", required=True, help="independently retained run SHA-256")
    parser.add_argument("--media", required=True, help="source ID in the pinned revision")
    parser.add_argument("--at-us", required=True, type=int, help="original integer microseconds")
    parser.add_argument("--baseline", type=Path, help="full retained baseline Cut JSON array")
    parser.add_argument("--candidate", type=Path, help="full retained candidate Cut JSON array")
    args = parser.parse_args()
    try:
        baseline, candidate = seek(
            DatasetRevision(args.store), args.run.read_bytes(), args.run_id, args.media, args.at_us,
            baseline=_read_cuts(args.baseline) if args.baseline is not None else None,
            candidate=_read_cuts(args.candidate) if args.candidate is not None else None,
        )
    except (OSError, ValueError, TypeError, RecursionError) as exc:
        parser.error(str(exc))
    print(json.dumps({"baseline": baseline, "candidate": candidate}))


if __name__ == "__main__":
    main()
