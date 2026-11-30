---
title: "The status bar's host resource usage is read with sysinfo on a blocking worker, and a browser on /app may read it"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 55, tokens: 501899 }
id: l-82eaec04
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2-fixes.md
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2.md
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/plan.md
  - src/web/runtime/internals.test.ts
  - src/web/runtime/internals.ts
  - src/web/runtime/main.ts
  - src-tauri/src/modules/sysmon.rs
  - src/modules/statusbar/lib/resourceUsage.test.ts
  - src/modules/statusbar/lib/resourceUsage.ts
  - src-tauri/src/modules/web_remote/app/policy.rs
---

## Decided
- Host CPU, RAM, Terax's own memory and the load average come from the `sysinfo` crate (features `system` only). The user chose it over hand-reading /proc plus windows-sys, so all three desktop OSes work with one code path.
- One `System` lives in managed state across calls: CPU usage is the change since the previous refresh, so a fresh `System` per call always reads 0 %.
- The command is async and samples inside `spawn_blocking`. It walks every process each time, and a sync Tauri command would run that on the main thread every 3 s.
- "Terax memory" is the resident memory of the app plus every descendant (shells and their jobs), summed by walking parent links and counting each pid once, so pid reuse cycles cannot loop.
- `sys_resource_usage` is a Read command in the web-remote policy, so `/app` shows the host's figures, not the browser machine's.
- The pill polls every 3 s only while the document is visible. A booting /app page already sends about 110 of the 120 commands per 10 s the rate limit allows, so the pill must stay cheap.

## Watch out
- sysinfo 0.40 changed `System::new()` and `System::load_average()` to return `Result`. Without them the command returns an error and the pill hides itself.
- Windows has no load average; the field is null there and the tooltip leaves it out.

In the code: `src-tauri/src/modules/sysmon.rs`, `src-tauri/src/modules/web_remote/app/policy.rs`, `src/modules/statusbar/ResourceUsagePill.tsx`, `src/modules/statusbar/lib/resourceUsage.ts`, preference `statusBarResourceUsage` in `src/modules/settings/store.ts`.
