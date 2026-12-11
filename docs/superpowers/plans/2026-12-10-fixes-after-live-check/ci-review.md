# Review of the CI fixes (2026-12-11), and what is left

PR #25, run 48736936095 on `96b6a9ff`: every job passes except
`rust-test (windows-latest)`. The agent stopped after `96b6a9ff` (07:30).

## What is done and kept

| Item | Commit | Verdict |
|---|---|---|
| 1 fish/bash/zsh script paths in `ci.yml` | `045408ab` | OK, `rust` job passes |
| 2 Windows engine crates compile (`job.rs` moved into `terax-pty-core`, `unix_reader` gated, agent `host::control` gated) | `77fbda09`, `d4133eed` | OK, engine crates check on windows-gnu |
| 3 macOS: AppImage helper and `setsid` gated | `885a7049` | OK, `rust-test (macos-latest)` passes |
| 4 `rerun-unacquired.yml` | `73055310` | OK. Permissions as planned; only `RUN_ID` from the event reaches the shell. Fires only once it is on `main`. |
| macOS host tests ignored on macOS | `85484bcf` (tests part) | OK, same pattern as the agent-server tests |

## What is wrong

### W1. The app crate still does not compile on Windows (blocks the merge)

`hosted.rs` gates single statements with `#[cfg(unix)]` and then uses
their result on every OS. Errors from the CI log
(`gh api repos/mahdyarief/terax-ai/actions/jobs/149819549684/logs`):

- `hosted.rs:426,429,440,448`: `wire` not found (`#[cfg(unix)] let wire = …` in `attach`)
- `hosted.rs:502,505`: `workspace` not found (`#[cfg(unix)] let workspace = …` in `stop_all`)
- `hosted.rs:178,230` and more: `connection` not found (it is `cfg(unix)`)
- `hosted.rs:228`: `listening` not found
- `hosted.rs:218`: mismatched types and an unreachable statement
- unused imports `PtySpec` (31) and `self` (34)

Statement-level cfg cannot work here: almost every function in the file
needs the socket. The fix in `ci-fixes.md` item 2 was a **module-level
twin**, so do that:

- `pty/mod.rs`: `#[cfg(unix)] pub(crate) mod hosted;` and
  `#[cfg(not(unix))] #[path = "hosted_unsupported.rs"] pub(crate) mod hosted;`
- Revert the statement-level cfg in `hosted.rs` back to the Unix-only code
  as it was at `eab75f53`, plus whatever `hosted.rs` change from the CI
  commits is still needed on Unix. `git diff eab75f53 HEAD -- src-tauri/src/modules/pty/hosted.rs`
  shows all of them.
- `hosted_unsupported.rs` gives exactly the items other files use, with the
  same signatures. Find them with
  `grep -rn "hosted::" src-tauri/src --include=*.rs | grep -v pty/hosted`:
  `Open`, `app_id`, `wire_id`, `attachable`, `attach`, `enabled`, `install`,
  `host_detached`, `host_set_enabled`, `host_status`, `host_stop_all`,
  `list`, `note_once`, `remember`, and anything `lib.rs` names in
  `generate_handler!`.
  - `enabled()` is `false`. `list()` is empty. `stop_all`/`host_stop_all` is `Ok(0)`.
  - `host_status` reports off, with the reason
    `background terminals need Linux or macOS in this build`.
  - `host_set_enabled(true)`, `attach` and `Open` return `Err` with that reason.
  - `app_id`/`wire_id`/`attachable` keep the same id arithmetic. Move
    `HOST_ID_BASE`, `app_id`, `wire_id`, `attachable` and their tests into
    a small shared file, or keep them in `hosted.rs` and re-export them from
    the twin. Do not copy them.
- Keep the `host_*` commands registered on every OS.

You cannot compile the app crate for Windows locally (`ring` needs
mingw, and installing system packages is not allowed). So:

1. `cargo check -j 2` and `cargo clippy -j 2 --all-targets` on Linux must
   pass. The pty tests must pass too:
   `cargo test -j 2 -p terax --lib pty` or the crate's real name.
2. Push and read the `rust-test (windows-latest)` log. Repeat until it is
   green. Each push is one commit with a real message, never `--amend` or
   a force-push.

### W2. `85484bcf` added a macOS runtime fallback that nobody asked for

`launchd()` now spawns a detached `setsid` process when `launchctl submit`
fails. The handover said "do not port the host to macOS". This is new
behaviour that has never run on a Mac, and it copies the body of the
Linux `setsid()`.

Revert only the `start.rs` part of `85484bcf` back to the plain
`launchctl submit` error, and keep the test ignores. If macOS needs a
fallback later, it gets its own plan.

### W3 (nit). `rerun-unacquired.yml` puts `${{ github.repository }}` in `run:`

It is not event text, so it is safe. Using `$GITHUB_REPOSITORY` is the same
length and follows the rule literally. Change it in the W2 commit, or leave
it.

## Done when

- PR #25 checks are all green: `gh pr checks 25 -R mahdyarief/terax-ai`.
  A macOS job cancelled with "was not acquired by Runner" counts once
  rerun by hand, `gh run rerun <id> --failed`.
- Still true: `terax` ≤ 21,122,192 bytes, and `terax-agent` ≤ 5,242,880.
  Neither should move, because the changes are cfg only.
- **Do not merge.** The reviewer merges.
