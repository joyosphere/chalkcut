#!/bin/sh
# Bash 5 can open its script on a vacant stderr. Source it from bash -c instead.
case $- in
  *c*) ;;
  *) exec /bin/bash -c 'shopt -u sourcepath; source "$0"' "$0" "$@" ;;
esac
set -eu
caller=$PWD
cd -- "$(dirname -- "$0")"
# Isolate each printf buffer so a failed write cannot replay bytes on the next fd.
notice() (
  local fd order=("$1" "$2")
  shift 2
  trap '' PIPE XFSZ
  for fd in "${order[@]}"; do
    [[ -e /dev/fd/$fd ]] && (printf '%s\n' "$@") >&"$fd" 2>/dev/null && return 0
  done
  return 0
)
die() { echo "$*" >&2; exit 1; }
library=''
if [[ $# == 2 && $1 == --library && -n $2 ]]; then
  library=$2
  [[ $library == /* ]] || library="$caller/$library"
elif [[ $# != 0 && !( $# == 1 && $1 == --check ) ]]; then
  die 'Usage: Open Field Console.command [--check | --library PATH]'
fi
port="${CHALKCUT_PORT-8746}"
[[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || die 'CHALKCUT_PORT must be 1..65535.'
[[ $port != 80 ]] || die 'CHALKCUT_PORT 80 is rejected; use 8746 or another port because the local server rejects this Host.'
no_open="${CHALKCUT_NO_OPEN-0}"
[[ $no_open == 0 || $no_open == 1 ]] || die 'CHALKCUT_NO_OPEN must be 0 or 1.'
url="http://127.0.0.1:$port"
ready() {
  local reply
  reply=$(curl -q --noproxy '*' -fsS --max-time 1 "$url/api/health" 2>/dev/null) && [[ $reply == '{"service":"chalkcut-field-console"}' ]]
}
child_ready() {
  local expected reply
  IFS= read -r expected < "$ready_file" && [[ $expected =~ ^[0-9a-f]{32}$ ]] || return 1
  reply=$(curl -q --noproxy '*' -fsS --max-time 1 "$url/api/launch-id" 2>/dev/null) &&
    [[ $reply == \""$expected"\" ]]
}
open_console() {
  [[ $no_open != 1 ]] || return 0
  if [[ -n ${CHALKCUT_ORCA_WORKTREE:-} ]] && command -v orca >/dev/null; then
    orca tab create --environment local --url "$url/" --worktree "path:$CHALKCUT_ORCA_WORKTREE" --split right --focus --json >/dev/null 2>&1 && return 0
  fi
  open "$url/" || notice 2 1 "Open $url/ manually."
}
if [[ ${1:-} != --check ]] && ready; then
  [[ -z $library ]] || die 'To reopen a library, stop the existing server or select another port.'
  notice 1 2 "Field Studio is already running: $url/" \
    "For future live reader support, stop the existing server and restart it with Open Field Console.command."
  open_console
  exit 0
fi
export CHALKCUT_MODEL_DIR="${CHALKCUT_MODEL_DIR:-$PWD/models}"
default_py=.venv/bin/python
[[ ! -x "$CHALKCUT_MODEL_DIR/venv/bin/python" ]] || default_py="$CHALKCUT_MODEL_DIR/venv/bin/python"
py="${CHALKCUT_PYTHON-$default_py}"
[[ $py == /* ]] || py="$PWD/$py"
[[ -f "$py" && -x "$py" ]] || die 'Set CHALKCUT_PYTHON to an executable Python; see FIELD-CONSOLE.md.'
for tool in ffmpeg ffprobe curl; do
  tool_path=$(command -v "$tool") || die "Missing executable $tool on PATH; see FIELD-CONSOLE.md."
  [[ -f $tool_path && -x $tool_path ]] || die "Missing executable $tool on PATH; see FIELD-CONSOLE.md."
done
if [[ ${1:-} == --check ]]; then
  "$py" -c 'import av; from studio.engine import Engine; Engine()'
  notice 1 2 'Local models and Python dependencies are ready. Camera is off.'
  exit 0
fi
ready_file=$(mktemp "${TMPDIR:-/tmp}/chalkcut-start.XXXXXXXX")
trap 'rm -f -- "$ready_file"' EXIT
start_server() {
  [[ -e /dev/fd/1 ]] || exec >/dev/null
  [[ -e /dev/fd/2 ]] || exec 2>/dev/null
  if [[ -n $library ]]; then
    exec "$py" -m studio.server --port "$port" --library "$library" --launcher-reopen --launcher-start 3>"$ready_file"
  fi
  exec "$py" -m studio.server --port "$port" --launcher-start 3>"$ready_file"
}
# Without an explicit input redirection, Bash gives a background job /dev/null.
if [[ -e /dev/fd/0 ]]; then
  start_server <&0 &
else
  start_server </dev/null &
fi
pid=$!
cleanup() { kill -TERM "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; rm -f -- "$ready_file"; }
trap cleanup EXIT
trap 'exit 0' INT TERM HUP
for ((i=0; i<100; i++)); do
  kill -0 "$pid" 2>/dev/null || die 'Server failed to start; see the error above.'
  if child_ready; then
    notice 1 2 "Field Studio: $url/ (Ctrl-C to stop)"
    open_console
    rc=0; wait "$pid" || rc=$?
    rm -f -- "$ready_file"
    trap - EXIT
    exit "$rc"
  fi
  sleep .15
done
die 'Local server did not report ready.'
