---
title: dy Windows installers are built by the release workflow on GitHub, not on the owner's machine
author: Mahdy
date: 2026-12-01
branch: dydev
cost: { minutes: 15, tokens: 0 }
id: l-8b27c4e1
scope: repo
status: active
src: agent
touches:
  - .github/workflows/release-dy.yml
---

## Decided
- `release-dy.yml` has a `windows-latest` job that builds the NSIS and MSI installers with `tauri.nosign.conf.json` and attaches them to the release, next to macOS and Linux (the owner's choice, 2026-12-01). This changes one point of the 2026-11-18 release learning: Windows is no longer built locally with `pnpm build:nosign` and uploaded by hand. The rest of that learning still holds.
- The repository is public, so GitHub's standard runners cost nothing; the job adds no bill.

## Watch out
- The first run of the Windows job is the test: it was added without a run. An existing tag can be rebuilt with "Run workflow" and its `tag` input; the upload uses `--clobber`.
- Pushing a `v*-dy` tag is now enough. Uploading local Windows installers as well would be overwritten by the job, or overwrite it.
- The agents step runs under `bash` on every runner, because its two commands must stop on the first failure and PowerShell does not do that for native commands.
- `tauri.windows.conf.json` still carries the WiX version by hand (no `-dy` suffix), so a version bump must still change it.
- A cold Windows build takes roughly 30 to 40 minutes; `rust-cache` shortens later ones.
