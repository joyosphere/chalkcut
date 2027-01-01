#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
../../node_modules/.bin/tsc -p ../clip-library/server
../../node_modules/.bin/tsc
exec env -i PATH="$PATH" LC_ALL=C sh -ec '
  . ./test/support/postgres.sh
  node ../../packages/db/migrate.mjs
  node .build/test/station-walkthrough.js "$@"
' station "$@"
