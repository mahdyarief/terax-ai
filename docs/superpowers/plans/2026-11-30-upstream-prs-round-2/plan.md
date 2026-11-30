# Take five more open upstream PRs into dy

## Context
The first sync (`../2026-11-30-upstream-sync/plan.md`) took every safe commit from `upstream/main` (up to ddc8a5f). This round takes **open, unmerged** PRs from crynta/terax-ai that were reviewed on 2026-11-30 and recorded in `docs/contributing/upstream-prs.md` under Later. About 1.5 h.

Applicability was checked with `git apply --check` of each PR's diff against dydev at `5b7ece8`. Re-check before each step: dydev moves.

## When
- Steps 1 to 3 can run **now**, beside the reload fixes and the monitor plan: they touch none of those files (`web_remote/`, `pty/`, `App.tsx`, `spaces/`, `src/web/`).
- Step 4 any time; it touches only `src-tauri/src/modules/git`.
- Step 5 only after the user has confirmed on their device that copy and paste in `/app` work (commit `b48d931`), because it changes the same input controller.

## The PRs, in this order
| # | PR | Author | Head | Change | How |
|---|---|---|---|---|---|
| 1 | [#1538](https://github.com/crynta/terax-ai/pull/1538) | mydd7 | `633aa470` | Autoscroll stops when the selection is pruned during a drag | cherry-pick |
| 2 | [#1473](https://github.com/crynta/terax-ai/pull/1473) | dhama-shashank-meesho | `43d63868` | A code fence with no language renders as a block | cherry-pick |
| 3 | [#1470](https://github.com/crynta/terax-ai/pull/1470) | AuricX | `e7719ab0` (2 commits) | `build-cli.mjs` finds the CLI in Cargo's real target dir | squash to one commit |
| 4 | [#1370](https://github.com/crynta/terax-ai/pull/1370) | Turing0x | `3b192e07` | `git commit` gets 180 s for slow hooks | by hand, 1 conflict |
| 5 | [#1551](https://github.com/crynta/terax-ai/pull/1551) | mydd7 | `53b9ac8e` | Ctrl+C cancels a paste still waiting for the clipboard | by hand, 2 conflicts |

## Steps
For each PR:
1. Fetch it: `git fetch https://github.com/crynta/terax-ai.git pull/<n>/head`. Confirm `FETCH_HEAD` is the head in the table; if the PR moved, read the new diff first.
2. Apply it as **one commit with the original author**:
   - one commit: `git cherry-pick FETCH_HEAD`;
   - several commits (#1470): `git cherry-pick -n <first>^..FETCH_HEAD`, then `git commit --author="<name and email of the PR's commits>"`.
3. Message: the PR's title, a body saying what changed for the user, `Taken from upstream PR crynta/terax-ai#<n>`, then the attribution line.
4. Run the area's tests (below). A failure caused by a dy difference is fixed in a separate follow-up commit that says why. If it cannot be fixed in about 15 minutes, `git revert` the pick (never reset) and leave the PR under Later with the reason.

### Per step
- **1 (#1538).** `pnpm exec vitest run src/modules/terminal/ghostty/selection`.
- **2 (#1473).** `pnpm exec vitest run src/components` (or the test the PR adds). Then look at one AI chat message and one Markdown preview with a bare fence on Terax Dev, if an instance is already running; do not start one for this.
- **3 (#1470).** Upstream's `rust-test (macos-latest)` failed on this PR although it changes one script. Open the failed run (`gh pr checks 1470 -R crynta/terax-ai`): if the failure is unrelated to the script, go on and say so in the commit; if it is the script, leave the PR under Later. Verify here with both `pnpm build:cli` and `CARGO_TARGET_DIR=/tmp/terax-cli-target pnpm build:cli`: each must end with `terax-cli` where `tauri build` expects it. **Do not run `pnpm tauri build`** while another agent's deploy is pending: it shares `src-tauri/target`.
- **4 (#1370).** Conflict in `src-tauri/src/modules/git` (`errors.rs`, `operations.rs` or `types.rs`): dy's git module has moved. Keep dy's structure and add only the PR's behaviour: the commit call uses the existing 180 s maximum, and a timeout names the commit hooks. Run `cd src-tauri && cargo test --locked --lib git`. If the PR has a test, keep it.
- **5 (#1551).** Conflicts in `GhosttyInputController.ts` and `GhosttyInputController.pasteKey.test.ts`. dy differs in one way that matters: in a browser (`nativePaste`) Ctrl+V is **not** consumed and no clipboard read is pending, so there is nothing to cancel there; the cancel applies only to the desktop path (`pasteFromClipboard`). Read `.trail/learnings/2026-11-29-a-browser-on-app-pastes-with-mahdy.md` first. Keep the PR's tests for legacy and Kitty modes, and add one: with `nativePaste` on, Ctrl+C still reaches the program and nothing throws. Run `pnpm exec vitest run src/modules/terminal/ghostty/input`.

## After all five
- `pnpm exec tsc --noEmit -p . && pnpm lint && pnpm test`, and `cd src-tauri && cargo clippy --all-targets --locked -- -D warnings` if step 4 landed.
- `docs/contributing/upstream-prs.md`: move each taken PR from Later to "Taken (next dy version)" with its author and a one-line change; leave the others with their reasons.
- CHANGELOG entry under the next dy version, like the existing upstream-PR entries.
- `trail check`, commit the docs. Push only if the user asks.

## Rules
- Stay on dydev. No branch, merge to main, tag, release or PR.
- One commit per upstream PR, original author kept.
- Keep line endings. Never run `cargo fmt` or `biome format --write` over whole files.
- No dependency changes.
- **Never restart or signal `terax-remote`.** Nothing here needs a deploy; steps 1, 2 and 5 are frontend, 3 is a build script, 4 ships with the next deploy.
- Other agents are working in this tree. Before each commit run `git status` and stage **only this step's files by path**; never `git add -A`.

## Waiting (recorded under Later)
- **#1505, #1483** (spaces boot): conflict in `useSpacesBoot.ts`, which now takes parked terminals at boot. After the reload work is deployed and stable. #1483's timeout must not fire while a parked set is being adopted.
- **#1468, #1375, #1391, #1486, #1516**: several conflicts each; review one at a time.
- **Dependabot (#1540, #1491, #1511, #1405, #1403):** need the user's approval.

## After the Solid migration
Upstream's drafts #1542 to #1550 replace the React frontend with Solid. When they merge, upstream frontend changes will stop applying to dy, and only Rust-side changes (`src-tauri/`) will still cherry-pick. So:
- take the small frontend fixes that matter (this plan) **before** that merge;
- afterwards, read upstream frontend fixes as bug reports and port the idea by hand;
- **Decided 2026-11-30: dy follows the migration**, to keep up with upstream. The port itself is not part of this plan and does not start while upstream's PRs are drafts; it gets its own plan when 0.10 is released.
- Until then, write dy features so the port is cheap: behaviour in Rust or in framework-free TypeScript with tests, and only thin React on top.

## Handover prompt
```
Read and carry out docs/superpowers/plans/2026-11-30-upstream-prs-round-2/plan.md (repo /home/dy/code/terax-ai, branch dydev). Do steps 1 to 4 now; do step 5 only if the user has confirmed copy/paste works on their device. Other agents are editing this tree: stage only your own files by path, and never restart terax-remote. Reply in Indonesian; code, commits and docs in English.
```
