---
title: A stored agent session is cleared by the agent's exit, never by the shell's
author: Mahdy
date: 2026-12-10
branch: dydev
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/pty/session.rs#PtyEvents"
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/agent_events.rs
  - src-tauri/src/modules/spaces/mod.rs
  - src-tauri/src/lib.rs
---

## Decided

- A pane's stored session is cleared when the detector reports `Transition::Exited` from **live** output (the shell's `133;D` while the link is armed, i.e. the agent command finished), through `PtyEvents::agent_exited` → `TauriAgentHost::forget_session`. It is never cleared from `agent_detect.finish`, because `finish` runs when the shell itself ends — which is exactly what an app quit looks like.
- A clear that arrives after the app started quitting is dropped (`clear_is_kept`, fed by `crate::session_ending()`). Quitting hangs every agent up, and the `SessionEnd` a dying agent sends would otherwise delete the sessions the next start resumes.
- Recording a session is never dropped by that guard: only clears are.

## Why the hook alone was not enough

- Only `claude`, `gemini` and `pi` have a `SessionEnd` hook installed by `modules::agent.rs`; `codex` has none (its spec lists `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `Stop`), and `opencode`/`grok` have no installer there at all. For those, waiting for `SessionEnd` means a closed agent keeps its id and comes back after a restart.
- The other direction is worse: whether each CLI also sends `SessionEnd` **on hangup** was not checked (driving an agent to quit inside a real PTY with the control server up was out of scope for round 1). Live detection is safe under either answer.

## Watch out

- `Transition::Exited` from `process` is only emitted for `133;D` while the link is armed; an unarmed `133;D` (an ordinary command finishing) stays quiet, so a shell running `ls` never clears anything.
- `SpacesStore::set_leaf_session` answers "unchanged" without applying when the pane already names that session: an agent reports the same id on every tool call, and each write bumped the space's rev, so every window reloaded on a `Conflict`.
- The resume line's store-clearing callback runs only when `try_send` succeeded (`forget_after_send`); a full input queue must leave the session for the next start.

In the code: `pty/session.rs` (`PtyEvents::agent_exited`, `forget_after_send`, reader loop); `pty/mod.rs` (`AppEvents::agent_exited`); `agent_events.rs` (`AgentHost::forget_session`, `clear_is_kept`); `spaces/mod.rs` + `spaces/ops.rs` (`session_is_already`); `lib.rs` (`session_ending`).
