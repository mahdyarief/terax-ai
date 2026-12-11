---
title: An agent's session id lives on its pane, and the resume line waits for the prompt mark
author: Mahdy
date: 2026-12-10
branch: dydev
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/agent_resume.rs
  - src-tauri/src/modules/agent_events.rs
  - src-tauri/src/modules/spaces/ops.rs
  - "src-tauri/src/modules/pty/agent_detect.rs#Signal"
  - "src-tauri/src/modules/pty/session.rs#ResumeLine"
---

## Decided

- The store keeps `session: {agent, sessionId}` on the pane's leaf, written from the hook path: the hook knows the shell, not the tab, so the store finds the leaf by pty id plus this run's instance (`spaces::ops::find_leaf_of_pty`).
- The reader thread types the resume command on `OSC 133;A` and clears the store at that same moment, because a timer either fires before the shell can take input or replays the id after a crash loop.
- `terminal.resumeAgents` lives in the frontend preferences because settings never reach Rust: a pane passes the session to `pty_open`, and Rust re-validates the agent and the id before anything is typed.

## Tried and ruled out

- Counting the typed line in the replay to prove "exactly once": the PTY's own echo counts it twice, so the test counts what the shell answered (`GOT:<line>`) instead of the typed bytes.
- Clearing the stored session at spawn instead of at write time: a shell that dies before its first prompt then loses the conversation for no reason.
- Putting the resume command in the shell integration profile: it would have to be done for every shell dialect (sh, bash, zsh, fish, pwsh, cmd) while the reader already sees every prompt mark.

## Watch out

- `Signal::Prompt` fires on every prompt; only `Option::take` in the reader makes it once, so nothing may re-arm it.
- A leaf of this run must never resume: `ptyInstance` matching is what tells "view this shell" from "start a new one".
- The store write goes through `SpacesStore::apply`, so it bumps the rev and wakes the writer; do not take the document lock around it (locate first, then apply).

In the code: `src-tauri/src/modules/agent_resume.rs` (`resume_argv`, `valid_session_id`); `spaces/ops.rs` (`SetLeafSession`, `find_leaf_of_pty`); `spaces/mod.rs` (`locate_pty`, `set_leaf_session`); `agent_events.rs` (`AgentHost::remember_session`); `pty/agent_detect.rs` (`Signal::Prompt`); `pty/session.rs` (`ResumeLine`, `spawn_with_resume`); `pty/mod.rs` (`pty_open` `resume`); `src/modules/spaces/lib/serialize.ts`, `src/modules/terminal/lib/pty-bridge.ts`.
