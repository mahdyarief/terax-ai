# CI is red on PR #25 (dydev → main): three code causes and a runner queue

Found 2026-12-11 on run `48698844501` for `eab75f53`. `main`'s last run
(PR #24) passed every job except two macOS jobs that were *cancelled*, so
these failures are new in `dydev`. PR #25 is not merged until CI is green.

| Job | Result | Cause |
|---|---|---|
| `rust` (ubuntu) | fail, exit 127 | shell-integration test paths in `ci.yml` still point at the old `src-tauri/src/modules/pty/scripts/` |
| `rust-test (windows-latest)` | fail, 9 errors | `terax-remote-protocol/src/host/find.rs` is Unix-only code compiled on Windows |
| `rust-test (macos-latest)` | fail, 1 error + 2 warnings | `workspace.rs` re-exports a Linux-only function on every OS |
| frontend, terminal-test (macOS, Windows), rust-test (ubuntu arm) | pass | |

Do 1, 2, 3, 4 in order, one commit each. Push to `dydev`; CI reruns on the PR.

## 1. CI points at the scripts' old folder

`58cffe21 refactor(pty): the engine is terax-pty-core` moved the shell
scripts and their tests to `src-tauri/crates/terax-pty-core/src/scripts/`,
but `.github/workflows/ci.yml` lines 147, 150 and 153 still run them from
`src-tauri/src/modules/pty/scripts/`. `fish` fails with "No such file or
directory" (exit 127); bash and zsh would fail the same way after it.

Fix: change the three paths to
`src-tauri/crates/terax-pty-core/src/scripts/{init.test.fish,bashrc.test.bash,zshrc.test.py}`.
Check locally: `fish --no-config <path>` (if fish is installed),
`bash <path>`, `python3 <path>` from the repo root, each exit 0.

## 2. The host's client code is compiled on Windows

`crates/terax-remote-protocol/src/host/mod.rs` declares `pub mod find;` and
`pub mod start;` for every OS. `find.rs` uses `std::os::unix::*`,
`OpenOptionsExt::mode`, `AsRawFd` and `libc::flock` without a `cfg`, so the
crate does not compile on Windows (`error[E0433]: cannot find unix in os`,
`find.rs:16-18, 47, 51, 63`). `libc` is a Unix-only dependency of this crate
(`[target.'cfg(unix)'.dependencies]` in its `Cargo.toml`), which is why it is
missing on Windows.

The host is Unix-only by design (plan `2026-12-10-terminal-host`, Task 5.5
not written; `terax-agent`'s host socket already reports itself unsupported
off Unix). So the Windows build must compile **without** the host, not with
a half port:

- Protocol crate: `#[cfg(unix)] pub mod find;`. Keep `start` and `env`
  compiling everywhere only if they do today without `find`; otherwise gate
  them too. Do not write Windows locking or named pipes.
- App (`src-tauri/src/modules/pty/hosted.rs` uses `find::connect_workspace`,
  `find::WAIT`, `start::StartSpec`, `start::Launched`): on non-Unix the
  module must still exist with the same public surface the rest of the app
  calls (`enabled`, `status`, `set_enabled`, `open`, `attach`, `list`,
  `stop_all`, `attachable`, `app_id`, `wire_id`, `note_once`, `remember`,
  the `host_*` commands, …), with these semantics:
  - `enabled()` is false; `set_enabled(true)` returns
    `Err("background terminals need Linux or macOS in this build")` (or the
    same message `terax-agent` gives), so Settings shows the reason and every
    pane opens in-process;
  - `status()` returns `running: false` with that `reason`;
  - `list()` is empty, `stop_all()` is `Ok(0)`, `open`/`attach` return
    `Err`.
  The smallest way is to gate only the bodies that touch `find`/`start`
  (`#[cfg(unix)]` on the connect/start helpers, a `#[cfg(not(unix))]`
  twin that returns the error). Do not duplicate the whole module.
- Tests in `terax-agent/tests/host_find.rs` and any app test that starts a
  host: `#![cfg(unix)]` / `#[cfg(unix)]`, matching the learning "Server-
  terminal tests only run on Linux and Windows" for which tests run where.
- `lib.rs`'s `generate_handler!` must still list the four `host_*` commands
  on every OS: `policy.rs`'s `every_command_in_generate_handler_is_classified`
  reads it as text.

Check locally, as far as this machine allows:
- `cargo check -j 2 --locked --workspace --all-targets` (Linux) and the full
  pty tests, as before.
- Windows: `rustup target add x86_64-pc-windows-gnu`, then
  `cargo check -j 2 --locked -p terax-remote-protocol -p terax-pty-core
  --target x86_64-pc-windows-gnu`. Crates with C build scripts (`-p terax`)
  may not check without mingw; if so, say so and rely on CI, do not install
  system packages.

## 3. macOS: a Linux-only function re-exported everywhere

`src-tauri/src/modules/workspace.rs:560`:
`pub use terax_pty_core::appimage::{appimage_env_overrides, compute_appimage_env_overrides};`
`compute_appimage_env_overrides` is `#[cfg(target_os = "linux")]`
(`terax-pty-core/src/appimage.rs:51-52`), so macOS fails with
`E0432 unresolved import`. Its callers are the tests at
`workspace.rs:1353-1383`.

- Split the re-export: `appimage_env_overrides` for every OS,
  `compute_appimage_env_overrides` under `#[cfg(target_os = "linux")]`, and
  gate the tests that call it the same way (check they are not already in a
  Linux-only module).
- The two warnings in the same macOS run, fix them too (`rust-test` does not
  use `-D warnings`, but they are this branch's):
  - `terax-pty-core/src/appimage.rs:10` unused `Path`, `PathBuf` off Linux:
    gate the import with `#[cfg(target_os = "linux")]`.
  - `terax-remote-protocol/src/host/start.rs:154` `setsid` unused on macOS:
    it is `#[cfg(unix)]` but only the Linux path calls it; either the macOS
    branch (`start.rs:136`) should call it (read what it does first) or the
    function should be `#[cfg(target_os = "linux")]`. Pick what matches the
    module's own doc comment and say which in the commit message.

Check: `cargo check --target aarch64-apple-darwin` will not work here
(no SDK); rely on CI and say so.

## 4. macOS jobs cancelled because no runner picked them up

Every red run on `main` and `dydev` from 2026-12-07 to 12-08 (CI runs
`47866714417`, `47867124858`, `48034125565`, `48060481019`), and both dy
release runs for `v0.9.9-dy` on 2026-12-04 (`47409584156`, `47417066301`),
failed only on macOS jobs that were *cancelled* with 0 steps. Their
annotations:

> failure: The job was not acquired by Runner of type hosted even after
> multiple attempts
> notice: Due to capacity constraints, jobs targeting macOS arm64 runners
> may experience longer queue times.

GitHub's macOS arm64 queue was full; the job never started. It is not our
code. The repo is public, so it is not minutes or billing. Linux and
Windows jobs in those runs passed.

Decision: **re-run such a run once, automatically**, and keep macOS
blocking. Making macOS `continue-on-error` was rejected: PR #25 showed a
real macOS compile error that it would have hidden.

- New workflow `.github/workflows/rerun-unacquired.yml`:
  - `on: workflow_run` for workflows `CI` and `Release (dy)`, `types:
    [completed]`.
  - Runs only when `github.event.workflow_run.conclusion` is `failure` or
    `cancelled` **and** `github.event.workflow_run.run_attempt == 1` (one
    automatic retry, never a loop).
  - `permissions: actions: write, checks: read` (nothing else).
  - Steps, with `gh` and `GH_TOKEN: ${{ github.token }}`:
    1. List the run's jobs (`gh api repos/${{ github.repository
       }}/actions/runs/<id>/jobs`). Keep jobs with `conclusion ==
       "cancelled"` and zero steps.
    2. For each, read its check-run annotations
       (`/check-runs/<job id>/annotations`); continue only if one contains
       `was not acquired by Runner`.
    3. If any matched: `gh run rerun <id> --failed -R ${{ github.repository
       }}`. Otherwise do nothing; a real failure stays red.
  - Each step prints what it decided (`no unacquired job`, `rerunning run
    N`), so the log explains itself.
  - Do not run untrusted input as shell: use the run id from the event
    payload only, quoted, and no PR titles or branch names in `run:`.
- `concurrency` in `ci.yml` (line 11, `cancel-in-progress: true`) is left
  as is; a re-run of the same run is not a new run in that group.

Checks:
- `actionlint` if available (`rustup`-style install into `~/.local/bin`
  is fine; no system package); otherwise
  `python3 -c 'import yaml,sys; yaml.safe_load(open(sys.argv[1]))' <file>`.
- A `workflow_run` workflow only runs from the default branch, so it does
  nothing for PR #25's own runs; it starts working once #25 is merged into
  `main`. Until then a macOS "not acquired" cancel on #25 is re-run by hand
  once (`gh run rerun <id> --failed`), and the report says so.
- It can only really be proven on GitHub. In the report say whether a
  macOS cancel happened during this task's CI runs and, if so, that the
  rerun workflow fired (`gh run list --workflow rerun-unacquired.yml`).

## Done

- CI on PR #25 green. A macOS job cancelled with "not acquired by Runner" on
  #25 is re-run by hand once (item 4 is not active before the merge); if it
  is cancelled again, report it with the run link instead of retrying more.
- No behaviour change on Linux: the full pty tests and
  `scripts/host/survives-a-unit-stop.sh` still pass.

## Not in this plan

- "Stop all" closing the tabs whose shells it ends, instead of giving them a
  new shell: open question for the user (seen 2026-12-11, 21 saved panes
  became 7). Do not change it here.
