# Take the safe upstream commits into dy

## Context
`upstream/main` (crynta/terax-ai, up to ddc8a5f, 2026-11-29) has 22 commits that are not in dydev's history.
- **Already in dy (10).** Nine were taken for 0.9.6-dy: #1520, #1514, #1515, #1521, #1466, #1478, #1506, #1484, #1464 (see `docs/contributing/upstream-prs.md`). Two were ported in dy's own way: #1460 and #1461.
- **Missing (12).**

This plan takes only the **safe** ones: commits that cherry-pick onto dydev with no conflict, one after another in the order below, and need no dependency change. The check was a simulated sequential cherry-pick with `git merge-tree --merge-base=<sha>^` against dydev at b9f8393. The rest are listed at the end with the reason they wait.

**When:** after Phase A of `docs/superpowers/plans/2026-11-30-web-mobile-and-blank-terminal/plan.md` is committed, and **before** its Phase B. #1523 and #1525 change `TerminalSelectionController`, which Phase B step B2 (touch scrolling, long-press selection) builds on.

## The commits, in this order

| # | Upstream sha | PR | Change | Files |
|---|---|---|---|---|
| 1 | ccaa50c | [#1523](https://github.com/crynta/terax-ai/pull/1523) | Terminal selection stops when the primary button is released. | `src/modules/terminal/ghostty/selection/TerminalSelectionController.ts` (+test) |
| 2 | 675d7ba | [#1525](https://github.com/crynta/terax-ai/pull/1525) | Slight movement during a selection click is ignored, so a click doesn't select. | same two files; needs #1523 first |
| 3 | 923139a | [#1496](https://github.com/crynta/terax-ai/pull/1496) | Window corners stay rounded behind modal overlays. | `src/styles/globals.css` |
| 4 | be3f434 | [#1430](https://github.com/crynta/terax-ai/pull/1430) | The palette hides file results that belong to a previous search scope. | `src/modules/command-palette/hooks/useFileSearch.ts` (+test) |
| 5 | 952419f | [#1519](https://github.com/crynta/terax-ai/pull/1519) | Test only: ble.sh keeps reporting the cwd after every prompt. The fix is already in dy. | `src/modules/terminal/ghostty/bashBleHook.test.ts` |

## Steps
For each commit, in the table's order:

1. Run `git cherry-pick <sha>` on dydev. This keeps the original author, as `docs/contributing/upstream-prs.md` requires.
2. Amend only the message, keeping the author: add `Taken from upstream PR crynta/terax-ai#<n>`, then the attribution line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
3. Run the tests for the touched area:
   - 1 and 2: `pnpm exec vitest run src/modules/terminal/ghostty/selection`
   - 3: no test; check that `pnpm exec biome lint src/styles/globals.css` shows no new warning compared with HEAD
   - 4: `pnpm exec vitest run src/modules/command-palette`
   - 5: `pnpm exec vitest run src/modules/terminal/ghostty/bashBleHook.test.ts`
4. If a test fails because dy differs from upstream, fix it in a separate follow-up commit and say why. If it can't be fixed in about 10 minutes, revert that pick with `git revert`, never a reset, and move the PR to "Later" with the reason.

After all five:
- Run `pnpm exec tsc --noEmit -p .` and `pnpm exec vitest run src/modules/terminal src/modules/command-palette`.
- Update `docs/contributing/upstream-prs.md`:
  - set "Last reviewed" to 2026-11-30 against dydev;
  - add the five to "Taken" (author, one-line change);
  - add the waiting ones below to "Later" with their reasons.
- Add a CHANGELOG entry under the next dy version, following the existing upstream-PR entries.
- Run `trail check`, commit the docs, and push dydev.

## Waiting, not in this plan

| PR | Why it waits |
|---|---|
| [#1420](https://github.com/crynta/terax-ai/pull/1420) closing the last Git graph in a space | Conflicts in `src/modules/tabs/TabBar.tsx` (dy changed the tab strip). Merge by hand later. |
| [#1497](https://github.com/crynta/terax-ai/pull/1497) keyboard-accessible shortcut recording | Conflicts in `src/settings/sections/ShortcutsSection.tsx` (a 106+/125− rewrite). Merge by hand later. |
| [#1522](https://github.com/crynta/terax-ai/pull/1522) link drags don't open URLs | Conflicts in `TerminalLinkInteraction.ts` and the selection test. Merge by hand after Phase B, which touches the same input path. |
| [#1526](https://github.com/crynta/terax-ai/pull/1526) Dependabot: 6 crate updates | Dependency change: needs the user's approval first. |
| [#1528](https://github.com/crynta/terax-ai/pull/1528) notification plugin npm/crate versions | Dependency change, and it conflicts in `package.json` and `pnpm-lock.yaml`. Needs approval. |
| [#1529](https://github.com/crynta/terax-ai/pull/1529) CI for upstream's migration branch | Not needed: dy doesn't use GitHub Actions. |

## Rules
- Stay on dydev: no branches, no merge to main, no tag, release or PR.
- One commit per upstream PR, keeping its author.
- Push after each green pick.
- Keep line endings as they are. Never run `cargo fmt` or `biome format --write`.
- No dependency changes in this plan.
- Nothing here needs a build or a `terax-remote` restart. Those happen with the next deploy, after asking the user.

## Handover prompt

```
Eksekusi docs/superpowers/plans/2026-11-30-upstream-sync/plan.md di repo D:\Github\agent-workspace\terax-ai (branch dydev), setelah Fase A dari docs/superpowers/plans/2026-11-30-web-mobile-and-blank-terminal/plan.md selesai dan sebelum Fase B. Fokus eksekusi: cherry-pick, tes unit, commit dan push per PR, lalu update docs/contributing/upstream-prs.md dan CHANGELOG. Jangan build, deploy, restart terax-remote, atau tes live. Laporkan dalam Bahasa Indonesia: commit per PR, hasil tes, dan PR yang gagal diambil beserta alasannya.
```
