# Solid 2 browser QA · NEEDS FIXES

**Candidate** `dydev` at `5198a3c7ccb2fdb4a4f90a1e7817e934ec3d3825`, parent `81ae39eb`. Clean starting tree. One reviewer on Ubuntu 26.04.1 LTS, Node 22.23.2, pnpm 11.9.0, Playwright 1.62.1 and headless Chromium 151.0.7922.34 (revision 1234). Run window 2026-12-15 03:58:48–04:00:07 UTC. Cleanup rechecked at 04:00:31 UTC.

**Decision** — Hold release. The committed runner failed before pairing. Independent checks on the actual release executable exposed a broken stylesheet and a pairing form that discards letters. No authenticated browser session was established. The [W1 package report](packages.md) also records a failing size gate and one failing web test. These remain open.

## Candidate and method

All five dist SHA-256 hashes matched packages.md. W1 recorded binary lengths and permissions only. All three matched mode 755 and their documented sizes. The hashes measured here establish a reference for this run.

| Release file | Bytes | SHA-256 |
|---|---:|---|
| terax | 32361520 | `8d753db9f00b1dd3416f8cd6ba7cb7c5c43004d966606b21861cc5afc032dff8` |
| terax-agent | 4020088 | `3448ba6b78432c06ae440b264c8df12a224387072ec7f6f54abadd30bdbf88f7` |
| terax-cli | 591088 | `2918396c859cfbdd4b6709510804a29321106e20e555c4f7bb39936a36688f9e` |

The runtime profile guard and runner preflight passed. Used a fresh disposable child of `.tools/profile/phase4/` with separate XDG paths, pinned headless shell copied into its browser cache and `src-tauri/target/solid2-phase4` as the Cargo target. All three loopback ports were free before launch. No production profile, service, installed CLI, external SSH host or real credential was used.

1. **FAIL — official run.** Ran `node scripts/qa/run-solid-remote.mjs` once. Vite reported ready in 660 ms on 1520, HMR on 1521. The listener at 18761 was a static Node file server (run-solid-remote.mjs lines 134–151). GET /monitor returned 404 with body “not found”. Test 01 timed out at solid-remote.spec.ts line 42 after 15 s. Exit 1, zero passed, one failed, eight did not run. No official screenshot was reached. Preflight checks ports and asset existence only.
2. **Supplementary live run.** After the static listener stopped and all three ports were free, launched the exact release `terax --remote-serve --bind loopback --port 18761` under private Xvfb and D-Bus with isolated HOME, XDG paths and a synthetic working directory. Verified the release process owned 127.0.0.1:18761. Used two desktop tabs followed by a distinct touch context, sequentially in one Chromium process. No responses or UI were mocked. The suite's explicit chromium.launch created a separate browser despite an attempted temporary connection hook. That browser closed after the failed suite. The reusable Chromium instance handled all actual release checks. This deviates from the requested single process across both stages. No product or test file was modified and the spec was not rerun.

## Live results

| Check | Expected and observed | Result |
|---|---|---|
| Unpaired desktop | /api/me and /api/tabs returned 401, POST /api/app/session returned 401. /monitor and /app/ returned 200 pairing HTML without runtime injection. Both showed the form, zero terminal canvases. | PASS for denial |
| Protected assets | /app/remote-runtime.js and /app/remote-relay.html returned 403. /remote-relay.html returned 404. | PASS |
| Pairing UI | Form rendered unstyled. A synthetic six-letter input left Connect disabled. A six-character mixed input sent only its two digits. Server returned 403 “No pairing is in progress.” Neither context gained a cookie. | FAIL |
| Actual pairing and watch-only access | No operator channel in the runner or usable native pairing control found. No code or grants were fabricated. Cannot verify code reuse, cookie flags, listed tabs, permission transitions, input or resize. | BLOCKED |
| Desktop terminal, editor and preview | Native log reported a 60×30 shell. No authenticated browser view, terminal echo, renderer, save/reopen, KaTeX, Mermaid or export collision evidence. | BLOCKED |
| Two tabs and continuity | Unpaired tabs open simultaneously. No authorized move, reload, SSH peer, remote sentinel, reconnect, agent resume or approval check. | BLOCKED |
| Mobile touch layout | Pairing input retained focus at reduced height. Rotated without horizontal overflow. CSS failed and minimum control height was 21 px. | FAIL |
| Mobile app, revoke and stop | No paired device. Quick keys, Fit, selection, drawer, live revocation, surviving desktop and explicit owner stop remain unverified. Process teardown does not prove owner stop. | BLOCKED |

## Performance and visual evidence

Single local samples with loopback-only routing and no warm-up or baseline. Measurements use navigation timing, first contentful paint and two animation frames after the pairing input appeared. CLS excludes recent input. Timing refers only to the unstyled pairing page. Desktop was 1440×900, mobile used touch and mobile viewport emulation at device scale 1. No physical keyboard or phone was involved.

| Capture | Viewport | TTFB / DOMContentLoaded / FCP / ready (ms) | CLS |
|---|---|---|---:|
| [Desktop monitor](screenshots/01-pairing.png) | 1440×900 | 6 / 34 / 40 / 56 | 0.01482 |
| [Desktop app denial](screenshots/desktop-app-unpaired.png) | 1440×900 | 3 / 26 / 36 / 48 | 0.01489 |
| [Desktop rejection](screenshots/desktop-invalid-code.png) | 1440×900 | Same monitor document | 0.01482 |
| [Mobile monitor](screenshots/mobile-monitor-unpaired.png) | 390×844 | 2 / 34 / 40 / 65 | 0 |
| [Reduced viewport](screenshots/mobile-keyboard-height.png) | 390×500 | Same monitor document | 0 |
| [Landscape pairing](screenshots/08-mobile-landscape.png) | 844×390 | Same monitor document | 0 |
| [Mobile app denial](screenshots/mobile-app-unpaired.png) | 390×844 | 3 / 31 / 36 / 62 | 0 |

- The four navigations produced 45 browser responses, **9 console errors**, zero page exceptions and four failed network requests. Four errors were CSS MIME refusals with corresponding `net::ERR_ABORTED` failures for /src/app/index.css. Four were expected /api/me 401s during bootstrap and one was the deliberate invalid pair POST 403. Separate API probes are excluded. Zero-error gate failed.
- No observed long tasks, horizontal overflow or controls outside the viewport. Every measured document was 21 px taller than its viewport. All three controls were present, with a minimum height of 21 px. No authenticated timings for first output, preview switch, reconnect or WebGPU are available. No extended polling or soak conclusion can be drawn.

## Required corrections before retest

1. Replace the static server with the candidate listener. Make preflight check /monitor HTML, /api/me denial, MIME types and fixture identity. Supply a private test operator channel to issue real codes, adjust grants and revoke test devices. Populate admitted space IDs and use a real tab creation result. W1 documents missing production scope assignment.
2. In web/src/web/PairingScreen.tsx lines 57–62, 94 and 124 accept the six-character alphabet from src-tauri/src/modules/web_remote/devices.rs:349. Preserve letters, normalize case and validate length. Add a mixed-code success and reuse test. Wire the referenced native Settings → Remote workflow.
3. Replace web/web-index.html:14's missing /src/app/index.css with a Vite-bundled stylesheet for the browser entry. Verify hashed CSS returns text/css, mobile targets and keyboard layout. Check the actual rendered app after pairing.
4. Keep desktop tabs alive across scenarios, use one isolated mobile context in the same browser, and exercise real state changes. The current spec recreates contexts, never pairs and never revokes. Assert visible scoped data and backend outcomes instead of nonempty bodies. Capture console, request and timing evidence automatically. Await owned process-tree shutdown even on early failure.
5. Repeat the full combined gate on the repaired SHA. Resolve W1's size and transport blockers separately. Physical Safari/Android, actual keyboard/PWA, installer/platform compatibility and soak remain deferred.

## Teardown

The runner stopped the static listener but warned that 1520 and 1521 remained busy. The reviewer terminated only the owned runner group, verified all three ports free, then launched the isolated release fixture. Both live contexts closed, the Chromium server closed, and the owned Xvfb/D-Bus/app group received SIGTERM. Both supervisors reported zero children. A PID comparison with the starting baseline showed no new Chromium, WebKit, Playwright, Vite, Terax or Xvfb processes. Existing unrelated processes were left alone. Ports 1520, 1521 and 18761 were free at the final check. Removed only the disposable run profile and generated Playwright failure artifacts. No raw traces, cookies, codes or private identifiers were retained.
