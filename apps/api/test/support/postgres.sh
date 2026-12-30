root=$(mktemp -d /tmp/chalkcut-pg.XXXXXX)
stop() {
  if [ -f "$root/data/postmaster.pid" ]; then
    "$bin/pg_ctl" -D "$root/data" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf "$root"
}
trap stop EXIT
bin=$(pg_config --bindir)
"$bin/initdb" -D "$root/data" -U fixture --no-locale -A trust >/dev/null
"$bin/pg_ctl" -D "$root/data" -o "-h '' -k $root -p 5432" -l "$root/log" -w start >/dev/null
export CHALKCUT_TEST_SOCKET="$root"
