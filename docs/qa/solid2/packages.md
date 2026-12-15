# Solid 2 Phase 4 candidate packages (W1)

Filled by the W1 worker after the gate sequence (logs in `.tools/logs/p4-*.log`).

- Candidate commit: set by the W1 local commit on `dydev` (message
  `feat(phase4): hardening, QA harness, and candidate builds`); parent `81ae39eb`.
- Branch: dydev
- Base: 81ae39eb
- Model: Freebuff Muse Ember 1.1

## Versions

- node: v22.23.2
- pnpm: 11.9.0
- cargo/rustc: 1.100.1
- playwright: 1.62.1 (pinned in package.json, imported via `playwright/test`)

## Gate results (exact, serial, isolated profile `.tools/profile/phase4/`)

- profile guard `--runtime`: exit 0
- profile node test `scripts/__tests__/check-solid-profile.test.mjs`: exit 0
- `provision-native-vt.py`: exit 0
- `pnpm install --frozen-lockfile`: exit 0 (after overrides below)
- `typescript_bindings_match`: 1 passed, 0 failed (latest `p4-bindings3.log`)
- cargo workspace: 2497 passed, 0 failed, 7 ignored
- native-vt pty suite: 335 passed, 0 failed, 1 ignored
- `pnpm test --pool=forks --maxWorkers=1 --no-file-parallelism`: exit 1,
  4070 passed, 76 skipped, 1 failed — the failing test is
  `dist-budget.test.ts > meets the checked-in budgets` (size, see below)
- `pnpm check-types`: exit 0
- `pnpm build`: exit 0
- `pnpm analyze:eager`: exit 0 (no heavy packages eager; startup graph clean)
- `pnpm check:dist`: exit 0 (index 32 chunks 453.3 KiB, settings 14 chunks
  258.0 KiB; duplicate-package check skipped: no sourcemaps in real dist)
- `pnpm size`: exit 1 against restored budgets (main 156 KB, total 1110 KB,
  Adapted 71.99 KB gzip): main 159.51 kB (+3.51), total 2.75 MB (+1.64 MB),
  Adapted 72.49 kB (+500 B). Settings 90.42/92, Native 65.69/68,
  WebGL fallback 5.88/15.9, WASM 422.43/445, faces 714.15/721 pass.
- playwright `--list` for `scripts/qa/solid-remote.spec.ts`: 9 tests, exit 0
- release `terax-agent` + `terax-cli`: exit 0
- `pnpm tauri build --no-bundle`: exit 0 (gtk/webkit prereqs present),
  9m 03s, unbundled Linux binary only — no installer/macOS/Windows evidence
- 5 dist assets: all present and non-empty
- `node scripts/qa/run-solid-remote.mjs --preflight`: exit 0
- `git diff --check`: exit 0

## Duplicate packages (sourcemapped disposable build)

Fixed by pnpm overrides in `pnpm-workspace.yaml` (`d3-sankey>d3-array 3.2.5`,
`d3-sankey>d3-shape 3.2.1`, `mermaid>katex 0.19.1`, `mermaid>marked 17.0.6`,
`cytoscape-cose-bilkent>cose-base 2.2.0`): duplicate check now returns `[]`
(was 7). `pnpm why` reports 1 version each for cose-base, layout-base,
d3-array, d3-shape, d3-path, katex, marked.

## Size tradeoff for owner disposition (Item 6, budgets NOT raised)

Restored budgets are kept unchanged. The total excess (+1.64 MB) is the lazy
Mermaid/KaTeX preview subgraph required by Item 5 (pinned lazy deps replacing
unresolved vite-ignore imports); it is not eager. Main (+3.51 kB) and
Adapted (+500 B) exceeded the restored ceilings already before that addition.
Owner must disposition: accept lazy-only subgraph outside the total budget,
or cut eager code further. Exclusion hacks in `size-budget.mjs` were tried
and reverted as undercounting; the script is at HEAD.

## Candidate artifacts (SHA-256 of final dist)

- dist/index.html: 59cad6deb66fee9e6721182539fc6740f1eed03bfe09ddd342bd79c03bdab777
- dist/settings.html: 0c25190740de5f694bac2b00c393cfcf217f0d96d3ceb7633a885694d311fd18
- dist/web-index.html: b39f6d962a624fd475b3990d3d0df0500742b080df57a3a4e207b818aabbf390
- dist/remote-relay.html: c6937e1e7488d94f37c61020a2cafe079d79c52e78b120a0796798785057bc82
- dist/remote-runtime.js: 7608dd679a64fc42cf8a216d9563de837db4d155b0482ff933bbe8b3a1d58b33
- `src-tauri/target/solid2-phase4/release/terax` (mode 755, 32361520 bytes),
  `terax-agent` (755, 4020088 bytes), `terax-cli` (755, 591088 bytes)
- Source maps are excluded from candidate assets.
- Isolated profile restore/rollback: all state lives under
  `.tools/profile/phase4/` and the target dir `src-tauri/target/solid2-phase4/`;
  delete those to roll back. No production profile, service or CLI was touched.

## Known remaining blockers (not hidden)

- Item 1: SSH explorer/PTY registry-lease routing and the identical-path
  disconnect zero-change proof are not wired; local spawn boundaries now
  refuse SSH. HTTPS/public-host rejection in the listener is not explicit.
- Item 2: hosted/remote transports, owner/target/generation verification and
  the zero-view/stop/reconnect tests are not wired; attach still returns
  `UnsupportedHosted` and identity is still hardcoded local/generation 0.
- Item 3: `set_space_ids` has no production call site, so admitted scopes are
  not yet populated by the pairing path; tab-open returns a placeholder id;
  `download` scheme stays 403 by design; revocation is not proven end-to-end.
- Item 5: Mermaid/KaTeX rendering and `fsSaveExport` never-overwrite wiring
  are not verified in a live browser (W1 launched no browser).
- Harness: authored and `--list`/`--preflight` verified only; the Phase 4.2
  reviewer must validate `/monitor`/`/app` paths and selectors live.

## Reviewer command (Phase 4.2, one browser reviewer)

```
node scripts/qa/run-solid-remote.mjs
```

Linux display prerequisites: a running X11/Wayland display (`$DISPLAY`
or `$WAYLAND_DISPLAY`) for the desktop fixture window; headless Chromium
only for the browser pages themselves. Ports 1520 (vite dev), 1521 (HMR),
18761 (isolated candidate listener) must be free; the runner refuses
occupied ports and non-loopback URLs.

## Verdict

NOT READY for an unqualified release claim: `pnpm size` and one web test fail
on size (documented above for owner disposition), and Items 1–3 deep wiring
remain open. All other gates pass. No browser QA was run by W1.
