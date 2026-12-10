# What survives a Terax restart

Terax restarts more often than its terminals do. This page says which parts of
a session come back by themselves, which ones come back by re-running
something, and which ones are gone.

## Shells do not survive a restart

A shell belongs to the Terax process: its PTY, its child process and its
history are owned by the process that opened it. Quitting Terax (or closing
its main window) ends every shell. Closing a window, reloading the page or
losing a device only drops that view; the shells keep running in the process
that still has them. See `TERAX.md` and
[the two-process model](architecture/two-process-model.md).

A restart therefore starts new shells in each pane's saved folder. What the
restart keeps is the layout, the folder of each pane, and — since 0.9.9 — the
agent conversation each pane was running.

## Agents come back to their conversation

Every agent Terax has hooks for reports its own session id (`claude`,
`codex`, `gemini`, `pi`, `opencode`, `grok`). Terax writes it on the pane's
leaf in `terax-spaces.json`:

```json
{ "kind": "leaf", "ptyId": 7, "ptyInstance": "run-4", "cwd": "/src/app",
  "session": { "agent": "claude", "sessionId": "0b98c1a4-…" } }
```

When that session ends the field is removed. On the next start, a leaf whose
shell no longer exists spawns a new shell in the saved folder and types the
agent's own resume command into it:

| Agent | Command |
|---|---|
| Claude Code | `claude --resume <id>` |
| Codex | `codex resume <id>` |
| Gemini CLI | `gemini --resume <id>` |
| Pi | `pi --session <id>` |
| OpenCode | `opencode --session <id>` |
| Grok | `grok --resume <id>` |

The line is typed when the shell draws its first prompt (the `OSC 133;A` mark
the shell integration emits), never on a timer, and the stored id is removed
at the same moment, so a crash loop cannot replay it. A pane whose shell is
still alive is shown, not resumed.

Session ids are restricted to letters, digits, `.`, `_`, `:` and `-` before
they are stored, so the line typed into the shell can never contain a quote, a
space or a newline.

**Settings → General → Terminal → Resume agents after a restart** turns this
off (`terminalResumeAgents`, on by default). The id is kept on this machine's
`terax-spaces.json`; it is not sent anywhere.

## What does not come back

- A command that was running in a shell: the shell is new, so only the agent
  conversation is resumed.
- Scrollback: the replay log belongs to the shell's process.
- A shell on a server (`--remote-serve` or SSH): the server's agent owns that
  terminal, so its resume line is the server's to type. Phase 2 of the
  terminal-host plan moves this to a server-side process.

## Why not keep the shells themselves

A shell that outlives the app needs a process that outlives the app. That is
what the terminal host in
`docs/superpowers/plans/2026-12-10-terminal-host/plan.md` builds: a small
per-user process (`terax-agent host`) owns the PTYs and the app becomes its
client. Until it lands, the shell is the app's, and this page describes what
the app can honestly promise.
