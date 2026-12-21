# Terax MCP and CLI guide

## Overview

MCP is a transport over the existing control socket. The stdio server
(`terax mcp`) speaks JSON-RPC 2.0 to the agent CLI and forwards allowed
operations to the desktop host through `terax-sdk`. The CLI commands use the
same operation names and validation. The host decides identity, capability
filtering, and approvals; nothing in the MCP payload can claim a pane, space,
or token.

Human-only actions are deliberately not tools: toggling orchestration, binding
a coordinator, launching/approving workers, taking over a worker, deciding
stop requests, editing team settings, and claiming coordinator proposals exist
in the desktop and paired web panels. Web access requires explicit per-device, per-Space grants. Stop confirmation requires the session that launched the worker.

## Prerequisites

1. **Orchestration enabled for the Space.** The Space preference
   `orchestration.enabled` must be true and the terminal must belong to the
   current activation epoch.
2. **Local, non-private terminal.** `delegation::public_agent` rejects private
   terminals, remote-preserved Spaces, and non-local Space environments. The
   terminal pane must still exist as the authenticated PTY generation for the
   same owner window. Otherwise the host returns `no_context`.
3. **Team MCP enabled.** In `WorkerPanel` → "Roles, skills & instructions"
   (`TeamSettings`), the "Enable MCP" toggle sets `team.mcp`. Disabling it removes orchestration operations. The four IDE tools remain independent.
4. **Agent CLI wired to the server.** The host injects
   `TERAX_CONTROL_ADDR` (loopback address), `TERAX_CONTROL_TOKEN`, and
   `TERAX_PANE_ID` into each terminal pane's environment. Point the agent's MCP
   client configuration at `terax mcp` so the child process is spawned from
   that pane's terminal and inherits those variables. The SDK refuses
   non-loopback addresses. Terax does not write MCP client config for
   Claude/Codex itself.
5. **Role.** A **coordinator** is a terminal pane explicitly bound by a human
   with "Bind current terminal" (`BindCoordinator`). Binding requires `manage`
   permission and `team.mcp`, and the coordinator is invalidated when the pane,
   PTY generation, Space, epoch, or team revision changes. A terminal that is
   already a live worker cannot be bound (`ineligible terminal`). A **worker**
   is a live non-manual, non-hidden run launched by the human from `WorkerPanel`
   in the current epoch and team revision, not yet complete. Worker scope takes
   precedence when a pane matches both; a worker may only call worker-scoped
   tools, and a coordinator may only call coordinator-scoped tools.

## Supported tools

Only operations present in the caller's capability list are listed by
`tools/list` and accepted by `tools/call`. The capability list is re-queried
on every call.

| Tool | Caller | Arguments | Notes |
|---|---|---|---|
| `get_context` | Any allowed pane | none | Inspect active tab/workspace context. |
| `open_file` | Any allowed pane | `path`, optional `line`, `column`, `focus` | Opens a file in the editor. |
| `show_preview` | Any allowed pane | `path`, `mode` (`preview`\|`split`), `beside`, `focus` | Shows a file preview. |
| `get_diagnostics` | Any allowed pane | `path`, optional `offset`, `revision` | Reads editor diagnostics. |
| `agent_list` | Coordinator | none | Lists live non-manual workers owned by this coordinator. |
| `agent_status` | Coordinator | `name` | Reads one of those workers' current status. |
| `agent_spawn` | Coordinator | `name`, `role`, `brief`, `requestId` | Proposes a new worker; requires human approval. |
| `agent_assign` / `task_create` | Coordinator | `name`, `brief`, `requestId` | Proposes a follow-up run for a role-bearing worker owned by this coordinator; requires human review. |
| `agent_stop` | Coordinator | `name`, `requestId` | Requests confirmation to stop a worker. |
| `task_report` | Worker | `message` | Records the worker's progress report. |
| `task_complete` | Coordinator | `name`, `revision` | Marks a worker complete only after a report and at the matching revision. |
| `skill_list` | Coordinator, Worker | none | Coordinator: shared skill ids. Worker: its assigned skill ids (shared + role + worker + task skills). |
| `skill_read` | Coordinator, Worker | `id` | Reads one skill from the same allowed set. |
| `role_list` | Coordinator | none | Lists configured roles (`id`, `provider`). |

String bounds enforced both by MCP schema/CLI validation and the host:
`name` ≤ 64, `role`/`id`/`requestId` ≤ 128, `brief` ≤ 8192, `message` ≤ 2048
bytes, and all must be non-empty. Unknown fields are rejected.

### Proposal flow and human review

`agent_spawn`, `agent_assign`, and `task_create` never launch a PTY directly.
They register a proposal keyed by `requestId` (scoped to pane and activation
epoch) and return:

```json
{ "proposalId": "<id>", "status": "pending_review" }
```

- Proposals live for 60 seconds and the queue holds at most 16 entries; a
  reused `requestId` with different arguments returns `request_conflict`, while
  an identical retry is idempotent (`pending_review` or `claimed`).
- A human sees the proposal under "Coordinator proposals" in `WorkerPanel`,
  clicks "Load" (`ClaimProposal`) to fill the draft, then reviews and launches
  via the normal Reserve → Approve flow. The model cannot approve its own
  request.
- `agent_assign`/`task_create` target an existing worker with a role and create
  a follow-up run named `<name>-next`; they require human review before launch.
- `agent_stop` returns `{ "status": "pending_confirmation", "id": "<id>" }`;
  a human allows or denies it in `StopRequests` (`DecideStop`). Confirmed stops
  affect only the exact PTY generation; the request expires after 60 seconds.
- `task_complete` succeeds only when the worker has reported, the supplied
  `revision` matches the current task revision (`u32`), and the run is not
  already complete.

## CLI equivalents

Run inside the target terminal pane so the `TERAX_CONTROL_*` variables are
present. Output is one JSON line: `{"ok":true,"result":{...}}`.

```sh
terax agent list
terax agent status --tab <name>
terax agent spawn --tab <name> --role <role-id> --brief "<text>" --request-id <id>
terax agent assign --tab <name> --brief "<text>" --request-id <id>
terax task create --tab <name> --brief "<text>" --request-id <id>
terax agent stop --tab <name> --request-id <id>
terax task report --message "<text>"
terax task complete --tab <name> --revision <n>
terax skill list
terax skill read --id <skill-id>
terax role list
```

Flags map to the same camelCase API fields (`--tab` → `name`,
`--request-id` → `requestId`, etc.). Unknown or duplicate flags are usage
errors. The CLI offers no approve, launch, takeover, settings, or coordinator
binding commands.

## MCP protocol details

- Transport: newline-delimited JSON-RPC 2.0 on stdio. Maximum line size is
  65536 bytes; oversized lines get JSON-RPC error `-32600` (for input) or
  `-32603` (for responses).
- `initialize` returns `protocolVersion: "2025-06-18"`,
  `capabilities: { tools: { listChanged: false } }`, and
  `serverInfo: { name: "terax", version: <crate version> }`. It may only be
  called once; other requests require the `notifications/initialized`
  notification first or fail with `-32002`.
- Methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`,
  `tools/call`. Unknown methods return `-32601`; malformed JSON `-32700`;
  invalid request `-32600`; invalid params `-32602`.
- `tools/call` returns MCP content on success:
  `{ "content": [{"type":"text","text":"<result JSON>"}], "isError": false }`.
  Host failures are returned as tool results with `isError: true` and text
  `"<code>: <message>"` (for example `permission_denied: ...` or
  `no_context: ...`), not JSON-RPC errors. Param validation errors and
  unsupported/out-of-scope tools are JSON-RPC `-32602` errors.
- Relative file paths in `open_file`, `show_preview`, and `get_diagnostics`
  are resolved to absolute paths before forwarding; other tools reject extra
  fields.

## Limitations

- **Local PTY required.** The MCP client runs inside the authorized host terminal. Browser sessions use the scoped relay for human controls. SSH and private terminals cannot use orchestration.
- **Explicit human approvals.** Worker launch, follow-up runs, and stops always
  wait for a human; proposals/stops expire after 60 seconds and cap at 16 per
  coordinator. There is no self-approval or bypass.
- **Capability-filtered surface.** In addition to IDE tools, a worker sees only `task_report`,
  `skill_list`, and `skill_read` (restricted to its assigned skills); a
  coordinator sees the agent/task/skill/role tools but not `task_report`.
  Missing tools are `unsupported`, not permission prompts. Duplicate worker
  names return `ambiguous_name`; unknown names `not_found`.
- **No shell/PTY control.** The MCP surface never offers shell execution,
  keystroke injection, PTY writes, or generic file writes; only the four
  generic editor/context tools and orchestration tools are exposed.
- **Team revision coupling.** Changing team settings (including toggling MCP)
  invalidates live proposals and coordinator binding (`stale_context`).
- Keep secrets out of briefs and reports: briefs may appear in process arguments, and reports are visible to authorized panel users.
