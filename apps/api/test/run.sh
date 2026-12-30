#!/bin/sh
# Only this private Unix socket is reachable; no credentials or existing DB required.
set -eu
node -v
root=$(mktemp -d /tmp/chalkcut-pg.XXXXXX)
bin=$(pg_config --bindir)
stop() {
  if [ -f "$root/data/postmaster.pid" ]; then
    "$bin/pg_ctl" -D "$root/data" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf "$root"
}
trap stop EXIT
"$bin/initdb" -D "$root/data" -U fixture --no-locale -A trust >/dev/null
"$bin/pg_ctl" -D "$root/data" -o "-h '' -k $root -p 5432" -l "$root/log" -w start >/dev/null
export CHALKCUT_TEST_SOCKET="$root"
for db in migration_test legacy_test; do
  "$bin/createdb" -h "$root" -p 5432 -U fixture "$db"
done
tsc --ignoreConfig --strict --skipLibCheck --noEmit --target es2024 --module nodenext ../../packages/db/test/*.ts
node --test ../../packages/db/test/migrate.test.mjs
for db in nfc_issue_first nfc_upgrade_first nfc_backfill; do
  "$bin/createdb" -h "$root" -p 5432 -U fixture "$db"
done
cat ../../packages/db/migrations/000?_*.sql ../../packages/db/migrations/0010_*.sql > "$root/through-0010.sql"
cp ../../packages/db/migrations/0011_reprint_jobs.sql ../../packages/db/migrations/0013_print_job_request_time.sql "$root/"
node --test .build/test/nfc-issuance-migration.test.js
CHALKCUT_TEST_DATABASE=postgres npm run migrate -w @chalkcut/db
"$bin/createdb" -h "$root" -p 5432 -U fixture -T postgres nfc_test
node --test .build/test/nfc-issuance.test.js
"$bin/createdb" -h "$root" -p 5432 -U fixture -T postgres station_test
node --test .build/test/station-job-claim.test.js
tsc -p ../clip-library/server/tsconfig.json
node --test .build/test/tap-activation.test.js
node --test .build/test/station-authorization.test.js
node --test .build/test/clip-media.test.js
node --test .build/test/issue-sticker-label.test.js
node --test .build/test/login-attempts.test.js
node --test .build/test/checkin.test.js .build/test/account-resolution.test.js .build/test/google-login.test.js
node --test .build/test/engine-stickers.test.js
# Run after the other suites: these flows read and reset both accounts and claims.
node --test .build/test/login-session.test.js
node --test .build/test/dev-login.test.js
node --test .build/test/member-clip-media.test.js
node --test .build/test/engine-clip-receipts.test.js
node --test ../clip-library/server/.build/test/clip-receipts.test.js
tsc -p ../checkin/server/tsconfig.json
node --test ../checkin/server/.build/checkin/server/test/failure.test.js
node --test ../checkin/server/.build/checkin/server/test/member-clips.integration.js
# The member-clips suite builds the local-only commands and their tests.
node --test ../checkin/server/.build/local/checkin/server/local/test/database.test.js
node --test ../checkin/server/.build/local/checkin/server/local/test/web.test.js
node --test ../checkin/server/.build/local/checkin/server/local/test/member-flow.test.js
node --test ../checkin/server/.build/checkin/server/test/sticker-printer.integration.js
