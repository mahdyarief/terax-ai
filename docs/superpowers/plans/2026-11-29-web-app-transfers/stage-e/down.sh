#!/usr/bin/env bash
# Download through the token route, the way the browser does it: mint a grant
# with `fs_download_grant`, then GET the token URL. Used by
# ../stage-e-checklist.md; nothing here is app code.
#
#   O=http://host:port COOKIE=cookie-jar SESSION=relay-session-id \
#   [OUT=dir] [RANGE=bytes=5-9] \
#   down.sh /path/on/host [more paths ...]
#
# Saves the body as OUT/<granted name> and prints the grant, the status line
# and the headers next to it.
set -euo pipefail
: "${O:?set O, e.g. http://100.84.56.62:7681}"
: "${COOKIE:?set COOKIE to the curl cookie jar of a device with the app grant}"
: "${SESSION:?set SESSION to the relay session id}"
out=${OUT:-.}
[ "$#" -gt 0 ] || { echo "nothing to download" >&2; exit 2; }
mkdir -p "$out"

paths=$(printf '%s\n' "$@" | jq -R . | jq -s .)
grant=$(curl -sS -b "$COOKIE" \
  -H "Origin: $O" \
  -H "X-Terax-Remote: 1" \
  -H 'Content-Type: application/json' \
  -H 'X-Terax-Cmd: fs_download_grant' \
  -H "X-Terax-Session: $SESSION" \
  --data "{\"paths\":$paths,\"workspace\":null}" \
  "$O/api/app/invoke")
if ! jq -e .token >/dev/null 2>&1 <<<"$grant"; then
  echo "grant failed: $grant" >&2
  exit 1
fi
echo "grant: $grant"
token=$(jq -r .token <<<"$grant")
name=$(jq -r .name <<<"$grant")
url="$O/api/app/download/$token/$(jq -rn --arg name "$name" '$name | @uri')"

range=()
[ -n "${RANGE:-}" ] && range=(-H "Range: $RANGE")
curl -sS -b "$COOKIE" "${range[@]}" \
  -D "$out/$name.headers" \
  -o "$out/$name" \
  -w 'status=%{http_code} bytes=%{size_download} name='"$name"'\n' \
  "$url"
grep -i '^content-\(disposition\|length\|range\):\|^accept-ranges:' "$out/$name.headers" || true
