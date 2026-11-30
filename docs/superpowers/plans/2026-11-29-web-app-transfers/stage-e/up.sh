#!/usr/bin/env bash
# One upload of several files, the way the browser does it: begin, chunks,
# finish. Used by ../stage-e-checklist.md; nothing here is app code.
#
#   O=http://host:port COOKIE=cookie-jar SESSION=relay-session-id \
#   [DIRS="empty/deep other/empty"] [CONFLICT=rename] [PACE=0.2] \
#   up.sh DEST local-file=remote/path [local-file=remote/path ...]
#
# Prints the finish response (`{"entries":[...]}`); on any non-200 it prints
# the response body and exits 1.
set -euo pipefail
: "${O:?set O, e.g. http://100.84.56.62:7681}"
: "${COOKIE:?set COOKIE to the curl cookie jar of a device with the app grant}"
: "${SESSION:?set SESSION to the relay session id}"

dest=${1:?usage: up.sh DEST local=remote ...}
shift
[ "$#" -gt 0 ] || { echo "nothing to upload" >&2; exit 2; }

pair_files=()
for pair in "$@"; do
  file=${pair%%=*}
  rel=${pair#*=}
  [ -f "$file" ] || { echo "no such file: $file" >&2; exit 2; }
  size=$(wc -c <"$file" | tr -d ' ')
  pair_files+=("$(jq -cn --arg path "$rel" --argjson size "$size" '{path:$path,size:$size}')")
done
files=$(printf '%s\n' "${pair_files[@]}" | jq -s .)
dirs=$(jq -cn --arg list "${DIRS:-}" '$list | split(" ") | map(select(length > 0))')
body=$(jq -cn \
  --arg session "$SESSION" \
  --arg dest "$dest" \
  --arg conflict "${CONFLICT:-rename}" \
  --argjson files "$files" \
  --argjson dirs "$dirs" \
  '{session:$session, destDir:$dest, workspace:{kind:"local"}, conflict:$conflict, files:$files, dirs:$dirs}')

# Every app route is same-origin and marked like the web client does it.
call() { curl -sS -b "$COOKIE" -H "Origin: $O" -H "X-Terax-Remote: 1" "$@"; }
status_of() { tail -n1 <<<"$1"; }
body_of() { sed '$d' <<<"$1"; }

begun=$(call -H 'Content-Type: application/json' --data "$body" \
  -w '\n%{http_code}' "$O/api/app/upload")
if [ "$(status_of "$begun")" != "200" ]; then
  echo "begin failed: $(status_of "$begun") $(body_of "$begun")" >&2
  exit 1
fi
begun=$(body_of "$begun")
id=$(jq -r .uploadId <<<"$begun")
chunk=$(jq -r .chunkSize <<<"$begun")
echo "upload=$id chunk=$chunk" >&2

index=0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for pair in "$@"; do
  file=${pair%%=*}
  offset=0
  split -b "$chunk" -d -a 5 -- "$file" "$tmp/part-"
  for part in "$tmp"/part-*; do
    bytes=$(wc -c <"$part" | tr -d ' ')
    got=$(call -X PUT -H 'Content-Type: application/octet-stream' --data-binary "@$part" \
      -w '\n%{http_code}' "$O/api/app/upload/$id?file=$index&offset=$offset")
    if [ "$(status_of "$got")" != "200" ]; then
      echo "chunk failed: file $index offset $offset -> $(status_of "$got") $(body_of "$got")" >&2
      exit 1
    fi
    offset=$((offset + bytes))
    sleep "${PACE:-0.2}" # 64 chunks per 10 s, per device
  done
  rm -f "$tmp"/part-*
  index=$((index + 1))
done

finish=$(call -X POST -w '\n%{http_code}' "$O/api/app/upload/$id/finish")
if [ "$(status_of "$finish")" != "200" ]; then
  echo "finish failed: $(status_of "$finish") $(body_of "$finish")" >&2
  exit 1
fi
body_of "$finish"
