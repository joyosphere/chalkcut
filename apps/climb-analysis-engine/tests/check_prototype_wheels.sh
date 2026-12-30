#!/bin/sh
# Run against the published prototype; never build, pull or modify its files.
set -eu
engine=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
proto=$(CDPATH= cd -- "${1:?supply the published prototype directory}" && pwd)
work=$(mktemp -d)
trap 'rmdir "$work"' EXIT
(cd "$proto" && shasum -a 256 -c SHA256SUMS)
for version in 3.12 3.14; do
    py=$(command -v "python$version")
    env -i HOME="$work" TMPDIR="$work" PATH=/usr/bin:/bin LANG=C LC_ALL=C \
        sandbox-exec -p '(version 1)(allow default)(deny network*)' "$py" -IB \
        "$engine/tests/check_prototype_wheel.py" "$proto"
done
for digest in 5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 \
              f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604; do
    docker -H "${DOCKER_HOST:-unix://$HOME/.colima/chalkcut-linux/docker.sock}" \
        run --rm --pull=never --network=none --read-only --cap-drop=ALL \
        --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
        --tmpfs /tmp:rw,exec,nosuid,nodev -v "$proto:/probe:ro" -v "$engine:/engine:ro" \
        "python@sha256:$digest" env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp \
        LANG=C LC_ALL=C python -IB /engine/tests/check_prototype_wheel.py /probe
done
