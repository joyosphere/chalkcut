"""Record an independently reviewed label snapshot from two local JSON objects."""
import argparse
from pathlib import Path

from .dataset import DatasetRevision
from .json_input import read_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store", required=True, type=Path, help="existing trusted local revision directory")
    parser.add_argument("--sources", required=True, type=Path, help="source ID to metadata JSON object")
    parser.add_argument("--labels", required=True, type=Path, help="label ID to reviewed label JSON object")
    parser.add_argument("--parent", help="previous revision SHA-256 for a full-snapshot correction")
    parser.add_argument("--holdout-axes", nargs="*", metavar="AXIS",
                        help="select schema v2; supply axes from site_wall, device, person (or none)")
    args = parser.parse_args()
    try:
        sources = read_json(args.sources)
        labels = read_json(args.labels)
        if not isinstance(labels, dict) or not labels:
            raise ValueError("expected a nonempty JSON object of reviewed labels")
        if any(not isinstance(label, dict) or label.get("prediction_seen") is not False
               for label in labels.values()):
            raise ValueError("independent labels required: prediction_seen must be false")
        digest = DatasetRevision(args.store).append(
            sources, labels, args.parent, holdout_axes=args.holdout_axes)
    except (OSError, ValueError, RecursionError) as exc:
        parser.error(str(exc))
    print(digest)


if __name__ == "__main__":
    main()
