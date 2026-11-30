---
title: The per-device invoke limit is a runaway guard set far above normal use, because a retried call outlives a handoff's ack
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 25, tokens: 0 }
id: l-4d1e7a93
scope: repo
status: active
src: agent
replaces: 2026-11-29-a-booting-app-page-nearly-uses-mahdy.md
touches:
  - "src-tauri/src/modules/web_remote/app/audit.rs#RATE_MAX_CALLS"
  - src/web/runtime/internals.ts
---

## Decided
- `RATE_MAX_CALLS` is 600 per 10 s per device, up from 120. The 429 retry in the browser runtime and the handoff exemptions stay.
- This replaces the earlier decision that "the limit itself stays as it is".

## Tried and ruled out
- Exempting more commands one by one. `pty_attach`, `pty_commit_handoff`, `pty_rollback_handoff` and `remote_take_parked` were already exempt, but the target's ack is a plain `plugin:event|emit_to`, which cannot be told apart from any other emit.
- Keeping 120 and relying on the retry: the retry runs for 10.75 s (`RATE_LIMIT_RETRY_DELAYS_MS`), and the source of a handoff waits 10 s for the ack (`attachWaiter.ts`), so a rate-limited ack always arrives after the rollback.

## Watch out
- Seen on aspirexc right after a restart: "move here" for three spaces at once. The first attached in 168 ms; the other two logged `handoff attached … at=11129ms` and `at=11178ms`, after main had already logged `handoff rollback … by=main`. The page then showed nothing new until a reload.
- A booting page sends about 110 invokes, and every keystroke in a terminal is one invoke, so 120 was reached by normal use. The limit guards against a runaway loop; the device already holds the app grant.
- Do not make the retry window longer than a handoff's ack timeout without changing both.

In the code: `RATE_MAX_CALLS` in `src-tauri/src/modules/web_remote/app/audit.rs`; `RATE_LIMIT_RETRY_DELAYS_MS` in `src/web/runtime/internals.ts`; the 10 s ack wait in `src/modules/spaces/lib/attachWaiter.ts`.
