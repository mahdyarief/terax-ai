# Stage E: runnable checklist

This is `plan.md` § Stage E as commands. The reviewer runs it; the executor
did not (no deploy, no live traffic, no browser).

Everything except the browser steps runs **on aspirexc**, through
`ssh dy-aspire`, because that is where `curl`, `jq` and the host's files are.
The browser steps run on the reviewer's machine against the same URL.

| | |
|---|---|
| Host | `aspirexc`, tailnet `100.84.56.62`, port `7681` |
| Unit / binary | `terax-remote` (systemd `--user`), `~/.local/bin/terax` |
| Device store | `~/.local/share/app.crynta.terax/remote-devices.json` |
| Upload staging | `~/.cache/app.crynta.terax/web-uploads` |
| Scratch space | `~/stage-e` (created and removed by this checklist) |
| Fixtures | `stage-e/up.sh`, `stage-e/down.sh` in this folder |

## Before you start

- **Two restarts, two shell losses.** §3 installs the build and grants two
  test devices; §14 removes them. Both restart `terax-remote`, which closes
  every shell the browser had. Say so in the plan's Status before §3.
- **Never edit the device store while the service runs.** It is read once at
  start and written back on every change; a live edit is silently lost.
- Each step prints what it checked. Put the outcome in
  [Results](#results); anything that does not match goes in the review.
- Read the commits first; the checklist proves behaviour, not intent:

  ```sh
  export SHA=<commit under review>
  git log --oneline bf1faba~1..$SHA -- \
    src-tauri/src/modules/web_remote src-tauri/src/modules/fs/upload_path.rs \
    src/modules/web-remote src/modules/explorer
  ```
- Constants from D3: 10 GiB and 50,000 files per upload, 8 MiB chunks, 64
  chunk requests per 10 s per device, 200,000 zip entries, 60 s download
  token, 30 min idle sweep.

## 1. Build on aspirexc (no downtime)

```sh
ssh dy-aspire "export PATH=\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH
cd ~/terax-ai
git status --porcelain
git fetch --prune origin
git checkout --detach $SHA
pnpm install --frozen-lockfile
pnpm build:nosign" 2>&1 | tail -25
```

`git status --porcelain` must be empty first; `~/terax-ai` is the shared
checkout, so a dirty tree means someone left work there.
Expect `Finished release [optimized]` and a fresh
`~/terax-ai/src-tauri/target/release/terax`. Build before pairing: codes
expire after 10 minutes.

## 2. Scratch space, env file, helper scripts

```sh
ssh dy-aspire 'mkdir -p ~/stage-e/evidence ~/stage-e/tmp ~/stage-e/up'
scp docs/superpowers/plans/2026-11-29-web-app-transfers/stage-e/up.sh \
    docs/superpowers/plans/2026-11-29-web-app-transfers/stage-e/down.sh \
    dy-aspire:stage-e/
ssh dy-aspire 'chmod +x ~/stage-e/up.sh ~/stage-e/down.sh'
ssh dy-aspire 'cat > ~/stage-e/env.sh' <<'SH'
export O=http://100.84.56.62:7681
export EV=$HOME/stage-e/evidence
export COOKIE=$HOME/stage-e/cookie-curl
export TMPDIR=$HOME/stage-e/tmp      # up.sh splits chunks here, never /tmp
code() {
  systemctl --user reload terax-remote >/dev/null
  sleep 2
  journalctl --user -u terax-remote --since "-1 min" \
    | grep "pair a browser" | tail -1 \
    | sed -n 's/.*#pair=\([A-Za-z0-9]*\).*/\1/p'
}
SH
ssh dy-aspire 'bash -n ~/stage-e/up.sh && bash -n ~/stage-e/down.sh && echo scripts ok'
```

## 3. Grant, install, start (restart 1 of 2)

Three temporary devices: `stage-e-browser` (the UI checks), `stage-e-curl`
(the API checks) and `stage-e-nogrant` (§13). Pair them **before** stopping;
the old binary pairs fine and the store is version-stable.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
code=$(code)
echo "open in the reviewer's browser, name it stage-e-browser, Pair:"
echo "  $O/monitor#pair=$code"
for name in stage-e-curl stage-e-nogrant; do
  code=$(code)
  curl -sS -c "$HOME/stage-e/cookie-$name" -o "$EV/pair-$name.json" \
    -w "$name pairing %{http_code}\n" -X POST "$O/api/pair" \
    -H "Origin: $O" -H "X-Terax-Remote: 1" -H 'Content-Type: application/json' \
    --data "{\"code\":\"$code\",\"deviceName\":\"$name\"}"
done
jq -r '.devices[] | "\(.name) app=\(.grant.app)"' \
  ~/.local/share/app.crynta.terax/remote-devices.json
SH
```

Open the printed URL before the code expires and pair; the two curls pair
`stage-e-curl` and `stage-e-nogrant` themselves. Expect two `200`s and a list
with all three devices at `app=false`.

```sh
ssh dy-aspire 'systemctl --user stop terax-remote && systemctl --user is-active terax-remote || true'
ssh dy-aspire 'bash -s' <<'SH'
set -e
f=$HOME/.local/share/app.crynta.terax/remote-devices.json
cp "$f" "$f.stage-e.bak"
jq '(.devices[] | select(.name == "stage-e-curl" or .name == "stage-e-browser") | .grant) |= {input:false,tabs:false,app:true}' "$f" > "$f.tmp"
install -m 600 "$f.tmp" "$f"
rm "$f.tmp"
jq -r '.devices[] | "\(.name) app=\(.grant.app)"' "$f"
SH
ssh dy-aspire 'install -m 755 ~/terax-ai/src-tauri/target/release/terax ~/.local/bin/terax && systemctl --user start terax-remote'
for i in $(seq 1 30); do curl -fsS -o /dev/null http://100.84.56.62:7681/monitor && break; sleep 1; done
ssh dy-aspire 'systemctl --user is-active terax-remote; ss -ltnp | grep 7681'
```

Expect `stage-e-curl app=true`, `stage-e-browser app=true`,
`stage-e-nogrant app=false`, service `active`, listener on `7681`.
`systemctl --user is-active` is expected to print `inactive` (and exit 3)
before the install.

## 4. Fixtures on the host

```sh
ssh dy-aspire 'bash -s' <<'SH'
set -e
rm -rf ~/stage-e/down ~/stage-e/big ~/stage-e/up/*
mkdir -p ~/stage-e/down/nested ~/stage-e/down/empty ~/stage-e/big
printf 'let answer: number = 42;\n' > ~/stage-e/down/answer.ts
printf 'Laporan Q3 — final\n' > "$HOME/stage-e/down/Laporan Q3 — final.txt"
head -c 1048576 /dev/urandom > ~/stage-e/down/nested/photo.png
printf 'locked\n' > ~/stage-e/down/nested/locked.txt
ln -sfn /etc ~/stage-e/down/outside
truncate -s 1G ~/stage-e/big/blob.bin
mkdir -p ~/stage-e/notes/nested
printf 'notes\n' > ~/stage-e/notes.txt
printf 'deep\n' > ~/stage-e/notes/nested/deep.txt
dd if=/dev/zero of=~/stage-e/big-200m.bin bs=1M count=200 status=none
dd if=/dev/zero of=~/stage-e/big-1g.bin bs=1M count=1024 status=none
find ~/stage-e/down -maxdepth 2 -printf '%y %p\n' | sort
SH
```

The last two files are the upload sources (200 MiB for §6, 1 GiB for §13);
`~/stage-e/big/blob.bin` is the sparse 1 GiB download source.

## 5. Session for the curl device

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
curl -sS -b "$COOKIE" -H "Origin: $O" -H "X-Terax-Remote: 1" \
  -H 'Content-Type: application/json' --data '{}' \
  -o "$EV/session.json" -w 'session %{http_code}\n' "$O/api/app/session"
jq -c '{id, label, headless, deviceName}' "$EV/session.json"
jq -r .id "$EV/session.json" > ~/stage-e/session
SH
```

Expect `200`, `headless: true`, `deviceName: "stage-e-curl"`.

## 6. S1: upload three files, one of them 200 MiB

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
pid=$(pgrep -x terax)
: > "$EV/s1-rss.log"
( while ps -p "$pid" >/dev/null; do ps -o rss= -p "$pid" >> "$EV/s1-rss.log"; sleep 1; done ) &
sampler=$!
O=$O COOKIE=$COOKIE SESSION=$SESSION ~/stage-e/up.sh /home/dy/stage-e/up \
  "$HOME/stage-e/big-200m.bin=big-200m.bin" \
  "$HOME/stage-e/notes.txt=notes.txt" \
  "$HOME/stage-e/notes/nested/deep.txt=nested/deep.txt" \
  | tee "$EV/s1-finish.json"
kill "$sampler" 2>/dev/null || true
find ~/stage-e/up -type f -printf '%s %p\n' | sort -k2
sha256sum ~/stage-e/big-200m.bin ~/stage-e/up/big-200m.bin
awk 'NR==1{first=$1} {if($1>max)max=$1} END{printf "rss first=%dKiB max=%dKiB growth=%.1fMiB\n", first, max, (max-first)/1024}' "$EV/s1-rss.log"
SH
```

Expect `entries` = `big-200m.bin`, `notes.txt`, `nested`; the two `sha256sum`
lines identical; `nested/deep.txt` present; **`growth` under 100 MiB** for a
200 MiB upload (host memory must not track file size).

## 7. S2: a folder tree with empty directories (API side)

The picker and the drop are §11; this checks that declared directories land.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
printf 'a\n' > ~/stage-e/picked-a.txt
printf 'b\n' > ~/stage-e/picked-b.txt
DIRS="picked/empty picked/sub/empty" \
O=$O COOKIE=$COOKIE SESSION=$SESSION ~/stage-e/up.sh /home/dy/stage-e/up \
  "$HOME/stage-e/picked-a.txt=picked/a.txt" \
  "$HOME/stage-e/picked-b.txt=picked/sub/b.txt"
find ~/stage-e/up/picked -printf '%y %P\n' | sort
SH
```

Expect `picked/empty` and `picked/sub/empty` to exist as directories, with
`a.txt` and `sub/b.txt` present.

## 8. S3: a name clash keeps both

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
before=$(sha256sum ~/stage-e/up/notes.txt)
O=$O COOKIE=$COOKIE SESSION=$SESSION ~/stage-e/up.sh /home/dy/stage-e/up \
  "$HOME/stage-e/notes.txt=notes.txt" | tee "$EV/s3-finish.json"
[ "$before" = "$(sha256sum ~/stage-e/up/notes.txt)" ] && echo "original unchanged"
ls -l ~/stage-e/up | grep -i notes
SH
```

Expect the finish entry `notes copy.txt`, the original's checksum unchanged,
and both files on disk. Nothing is ever overwritten.

## 9. S4: cancel halfway leaves nothing behind

This one is four calls, so no script; `CONFLICT` stays at the default.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
body=$(printf '{"session":"%s","destDir":"/home/dy/stage-e/up","workspace":{"kind":"local"},"conflict":"rename","files":[{"path":"cancel.bin","size":1073741824}],"dirs":[]}' "$SESSION")
begun=$(curl -sS -b "$COOKIE" -H "Origin: $O" -H "X-Terax-Remote: 1" \
  -H 'Content-Type: application/json' --data "$body" -w '\n%{http_code}' "$O/api/app/upload")
id=$(sed '$d' <<<"$begun" | jq -r .uploadId)
echo "upload=$id begin=$(tail -n1 <<<"$begun")"
head -c 8388608 ~/stage-e/big-1g.bin > ~/stage-e/tmp/first-chunk.bin
for off in 0 8388608; do
  curl -sS -b "$COOKIE" -H "Origin: $O" -H "X-Terax-Remote: 1" -X PUT \
    -H 'Content-Type: application/octet-stream' --data-binary @$HOME/stage-e/tmp/first-chunk.bin \
    -w " chunk@$off %{http_code}\n" "$O/api/app/upload/$id?file=0&offset=$off"
done
curl -sS -b "$COOKIE" -H "Origin: $O" -H "X-Terax-Remote: 1" \
  -X DELETE -o /dev/null -w 'delete %{http_code}\n' "$O/api/app/upload/$id"
ls -A ~/.cache/app.crynta.terax/web-uploads
ls ~/stage-e/up
SH
```

Expect `chunk@0 200`, `chunk@8388608 200`, `delete 204`, an empty
`web-uploads` listing, and no `cancel.bin` in `~/stage-e/up`.

## 10. S5: downloads

`down.sh` mints the grant and GETs the token URL. A `.ts` file is the type
today's `asset_type` refuses; the file names in the headers matter for §11.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
export SESSION
mkdir -p "$EV/downloads"
OUT=$EV/downloads O=$O COOKIE=$COOKIE ~/stage-e/down.sh ~/stage-e/down/answer.ts
cat "$EV/downloads/answer.ts"
echo "--- range:"
RANGE='bytes=5-9' OUT=$EV/downloads/range O=$O COOKIE=$COOKIE ~/stage-e/down.sh ~/stage-e/down/answer.ts
SH
```

Expect `status=200 bytes=25`, the file's own bytes, and for the range
`status=206 bytes=5` with `Content-Range: bytes 5-9/25`.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session); export SESSION
pid=$(pgrep -x terax); : > "$EV/s5-rss.log"
( while ps -p "$pid" >/dev/null; do ps -o rss= -p "$pid" >> "$EV/s5-rss.log"; sleep 1; done ) &
sampler=$!
OUT=$EV/downloads O=$O COOKIE=$COOKIE ~/stage-e/down.sh ~/stage-e/big/blob.bin
kill "$sampler" 2>/dev/null || true
sha256sum ~/stage-e/big/blob.bin "$EV/downloads/blob.bin"
awk 'NR==1{first=$1} {if($1>max)max=$1} END{printf "rss first=%dKiB max=%dKiB growth=%.1fMiB\n", first, max, (max-first)/1024}' "$EV/s5-rss.log"
SH
```

Expect `status=200 bytes=1073741824`, identical checksums, and **`growth`
under 100 MiB** while 1 GiB streams through.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session); export SESSION
OUT=$EV/downloads O=$O COOKIE=$COOKIE ~/stage-e/down.sh ~/stage-e/down
echo "--- folder zip:"
tar -tf "$EV/downloads/down.zip"
echo "--- three-item zip:"
OUT=$EV/downloads/multi O=$O COOKIE=$COOKIE ~/stage-e/down.sh \
  ~/stage-e/down/answer.ts ~/stage-e/down/nested/photo.png "$HOME/stage-e/down/Laporan Q3 — final.txt"
tar -tf "$EV/downloads/multi/down.zip"
echo "--- non-ASCII grant name and header:"
grep -i '^content-disposition:' "$EV/downloads/range/answer.ts.headers"
grep -i '^content-disposition:' "$EV/downloads/Laporan Q3 — final.txt.headers"
SH
```

Expect from the folder zip: `answer.ts`, `empty/`, `nested/`,
`nested/photo.png`, `Laporan Q3 — final.txt` and `_errors.txt` (naming
`nested/locked.txt`), with **no** `outside` entry — the symlink to `/etc` is
skipped. The three-item zip instead holds exactly three entries at its root,
`answer.ts`, `photo.png` and `Laporan Q3 — final.txt`: no `nested/`, no
`empty/`, no `_errors.txt`. The `.ts` header is
`attachment; filename="answer.ts"; filename*=UTF-8''answer.ts`, and the
non-ASCII header carries a `filename*=UTF-8''…` form that Chrome saves as
`Laporan Q3 — final.txt` (§11).

## 11. S6: the page itself (`stage-e-browser`)

Open `http://100.84.56.62:7681/app/` in the reviewer's browser (Playwright:
reuse one persistent profile, the cookie survives §3's restart), then:

1. Explorer, right-click a folder: **Upload files…**, **Upload folder…**,
   **Download as zip**. Right-click a file: **Download** only. Right-click
   the empty area: both Upload items.
2. Drag a folder with nesting and an empty directory onto a **subfolder
   row**: the row highlights while dragging, the toast appears, the tree
   refreshes when it is done, and `find` on the host shows the empty
   directory. Repeat through **Upload folder…**: the same tree, without the
   empty directory (the menu's tooltip says so).
3. Drop the 200 MiB file: the toast shows bytes, speed and time left, and
   **Cancel** stops it; nothing appears in the destination. While it runs,
   closing the tab asks before leaving.
4. **Download** on `answer.ts` saves the file (the old asset scheme refuses
   that type). **Download as zip** on `down` saves `down.zip`; `tar -tf`
   matches §10. Select three items: one `down.zip` whose entries sit at the
   root.
5. Download `Laporan Q3 — final.txt`: the browser's download list and the
   saved file keep the non-ASCII name.
6. Nothing above renders on the desktop build; this scope is `/app` only.

## 12. S7: a device without the app grant gets 403

`stage-e-nogrant` is the never-granted device; revoking a granted device
takes the same branch (`caller.grant.app == false`), but needs a stop, an
edit and a start, which §3 already proved works. Its cookie still answers
`/api/me` and the monitor pages, so it is paired, just not app-granted.

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
C=$HOME/stage-e/cookie-stage-e-nogrant
id=0123456789abcdef0123456789abcdef
call() {
  method=$1 path=$2; shift 2
  curl -sS -b "$C" -H "Origin: $O" -H "X-Terax-Remote: 1" -X "$method" \
    -o "$EV/nogrant.body" -w "$method $path -> %{http_code}\n" "$@" "$O$path"
  cat "$EV/nogrant.body"; echo
}
call POST /api/app/upload \
  -H 'Content-Type: application/json' --data '{"session":"x"}'
call POST /api/app/session -H 'Content-Type: application/json' --data '{}'
call PUT  "/api/app/upload/$id?file=0&offset=0" --data-binary 'x'
call POST "/api/app/upload/$id/finish"
call DELETE "/api/app/upload/$id"
call GET  "/api/app/download/$id/x.txt"
curl -sS -b "$C" -o /dev/null -w 'invoke fs_download_grant -> %{http_code}\n' \
  -X POST "$O/api/app/invoke" -H "Origin: $O" -H "X-Terax-Remote: 1" \
  -H 'Content-Type: application/json' -H 'X-Terax-Cmd: fs_download_grant' \
  -H 'X-Terax-Session: whatever' --data '{"paths":["/home/dy/stage-e/down/answer.ts"],"workspace":null}'
curl -sS -b "$C" -o /dev/null -w '/api/me -> %{http_code}\n' "$O/api/me"
curl -sS -o /dev/null -w '/monitor -> %{http_code}\n' "$O/monitor"
SH
```

Expect `403` and `This device may not use the app.` on all seven app calls,
and `200` for `/api/me` and `/monitor`.

## 13. S8: the app stays responsive during a 1 GiB upload

```sh
ssh dy-aspire 'bash -s' <<'SH'
source ~/stage-e/env.sh
SESSION=$(cat ~/stage-e/session)
O=$O COOKIE=$COOKIE SESSION=$SESSION ~/stage-e/up.sh /home/dy/stage-e/up \
  "$HOME/stage-e/big-1g.bin=big-1g.bin" > "$EV/s8-upload.log" 2>&1 &
upload=$!
sleep 3
for i in $(seq 1 20); do
  curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' -b "$COOKIE" \
    -H "Origin: $O" -H "X-Terax-Remote: 1" -H 'Content-Type: application/json' \
    -H 'X-Terax-Cmd: pty_list_shells' -H "X-Terax-Session: $SESSION" \
    --data '{}' "$O/api/app/invoke"
  sleep 0.5
done | tee "$EV/s8-invokes.txt"
wait "$upload"; echo "upload exit=$?"
tail -2 "$EV/s8-upload.log"
SH
```

Expect every line `200`, each `time_total` well under 1 s, no `429`, and the
upload finishing with its `entries` JSON. Chunk requests have their own
64-per-10-s budget, so the command limiter is untouched.

## 14. Teardown (restart 2 of 2)

```sh
ssh dy-aspire 'systemctl --user stop terax-remote || true'
ssh dy-aspire 'bash -s' <<'SH'
set -e
f=$HOME/.local/share/app.crynta.terax/remote-devices.json
jq 'del(.devices[] | select(.name | startswith("stage-e-")))' "$f" > "$f.tmp"
install -m 600 "$f.tmp" "$f"; rm -f "$f.tmp" "$f.stage-e.bak"
rm -rf ~/stage-e ~/.cache/app.crynta.terax/web-uploads/*
jq -r '.devices[] | "\(.name) app=\(.grant.app)"' "$f"
SH
ssh dy-aspire 'systemctl --user start terax-remote'
for i in $(seq 1 30); do curl -fsS -o /dev/null http://100.84.56.62:7681/monitor && break; sleep 1; done
ssh dy-aspire 'systemctl --user is-active terax-remote; ls -A ~/.cache/app.crynta.terax/web-uploads'
```

Expect the pre-existing devices only (`Lenovo laptop`, `ThinkX`,
`Playwright check` were the list on 2026-11-29), no `stage-e-*` device, an
empty staging folder, and `/monitor` `200`.

## Results

| # | Scenario | Expected | Actual | Pass |
|---|---|---|---|---|
| S1 | 3 files incl. 200 MiB, RSS | files land, checksums equal, growth < 100 MiB | | |
| S2 | folder with empty dirs, picker and drop | same tree, empties from the drop | | |
| S3 | name clash | `notes copy.txt`, original unchanged | | |
| S4 | cancel halfway | nothing in dest, staging empty | | |
| S5 | `.ts`, 1 GiB, folder zip, 3-item zip, non-ASCII | all stream, zips match the tree, name kept | | |
| S6 | the page | menu, drop target, toast, cancel, downloads | | |
| S7 | no `app` grant | 403 on every app route, `/api/me` 200 | | |
| S8 | 1 GiB upload while typing | all app calls 200, no 429 | | |

## If something fails

| Symptom | Look at |
|---|---|
| `401 Pair this device first` | the cookie jar is wrong or the device was removed; re-pair |
| `403 This device may not use the app` | grant not applied, or applied while running (§3) |
| `403 This origin is not allowed` | `Origin` must equal `Host` exactly, scheme aside |
| `403 Missing the web client's request header` | app calls need `X-Terax-Remote: 1`; the download GET must not |
| `404 Upload not found` / `Download not found` | wrong device or session, aborted upload, >60 s token, zip token reused |
| `409` with `{"received":n}` | chunk offset is behind; resume at `n` (the browser does this itself) |
| `413` on a chunk | chunk larger than `chunkSize`, or a proxy holding a 1 MiB body cap |
| `429 Too many transfer requests` | more than 64 chunks per 10 s; `PACE=0.3` |
| `429 Too many commands` | the 120-per-10-s command budget, not transfers (§13 must show none) |
| `_errors.txt` missing `nested/locked.txt` | the file became readable; the fixture is the problem |
| zip has `outside/` | **finding**: symlinks must never be followed |
