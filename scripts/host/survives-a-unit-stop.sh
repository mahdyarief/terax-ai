#!/bin/sh
# Phase 4, Task 4.2 (Linux, systemd): a host started by an application that
# lives in its own transient unit must not die when that application's unit
# stops. The app here is a unit of this script's own making; the host is
# started the way the app starts it, as a nested `systemd-run --user` unit.
#
# Uses only units it created (`--collect`, unique names) and stops them.
# Never touches terax-remote or any unit it did not create.
#
# Usage: scripts/host/survives-a-unit-stop.sh [path-to-terax-agent]
set -eu

AGENT=${1:-src-tauri/target/debug/terax-agent}
[ -x "$AGENT" ] || { echo "no agent at $AGENT (build it first)" >&2; exit 2; }
# The unit does not run in this directory.
AGENT=$(realpath "$AGENT")

TMP=$(mktemp -d "${TMPDIR:-/tmp}/terax-host-check.XXXXXX")
SOCK="$TMP/host.sock"
STAMP=$$
APP_UNIT="terax-check-app-$STAMP"
HOST_UNIT="terax-check-host-$STAMP"
cleanup() {
  systemctl --user stop "$APP_UNIT" >/dev/null 2>&1 || true
  systemctl --user stop "$HOST_UNIT" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

# The "app": a transient unit that starts the host in a unit of its own and
# then sleeps, like a desktop app that stays open.
systemd-run --user --unit="$APP_UNIT" --collect --quiet --property=Type=exec -- \
  sh -c "systemd-run --user --unit='$HOST_UNIT' --collect --quiet --property=Type=exec -- '$AGENT' host --socket '$SOCK' --idle-exit 120; exec sleep 300" \
  || { echo "the app unit did not start" >&2; exit 1; }

i=0
until [ -S "$SOCK" ] || [ "$i" -ge 100 ]; do i=$((i + 1)); sleep 0.1; done
[ -S "$SOCK" ] || { echo "the host never created $SOCK" >&2; exit 1; }

HOST_PID=$(systemctl --user show -p MainPID --value "$HOST_UNIT")
echo "host pid $HOST_PID in $HOST_UNIT, socket $SOCK"
[ "$HOST_PID" != "0" ] || { echo "the host unit has no main process" >&2; exit 1; }

# Stopping the app's unit is what a quit or a deploy does.
systemctl --user stop "$APP_UNIT"
sleep 1

if ! kill -0 "$HOST_PID" 2>/dev/null; then
  echo "FAIL: the host died with the app unit" >&2
  exit 1
fi
[ "$(systemctl --user show -p SubState --value "$HOST_UNIT")" = "running" ] \
  || { echo "FAIL: the host unit is not running" >&2; exit 1; }
# The socket still accepts: a client can reach the surviving host.
python3 - "$SOCK" <<'PY' || { echo "FAIL: the socket no longer accepts" >&2; exit 1; }
import socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(2)
s.connect(sys.argv[1])
s.close()
PY

echo "PASS: the host outlived the app's unit"
