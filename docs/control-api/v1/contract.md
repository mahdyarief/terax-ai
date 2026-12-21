# Terax Public Control API v1 — Temporary 0P Contract

Status: **temporary draft for stage 0P**, not frozen. Schema, operation names,
and error details may change after the 0P prototype and permission review.
Consumer code must treat unknown response fields as ignorable and must not
assume this draft is a stable release.

## Rules

- Wire fields are `camelCase`. Rust DTOs live in
  `C/terax-control-protocol/src/public/` and are separate from private request
  types.
- `hostId` and `spaceId` are assigned by the host from the authenticated
  channel. A payload that tries to claim or switch them is rejected
  (`forbidden`, reason `cross_scope`). A caller may only read or mutate the
  Space bound to its session.
- Orchestration is disabled by default per Space:
  `enabled:false`, `revision:0`, `activationEpoch:0`.
- `revision` is a monotonically increasing integer for preference/control
  state. `activationEpoch` increments on every ON/OFF transition. A preference change
  must send `expectedRevision` and the current `activationEpoch`; a mismatch is rejected as `stale_context`.
  Stale approvals, tabs, or panes from an old epoch are also rejected as
  `stale_context`.
- No public operation injects keystrokes or writes raw PTY input. `sendKeys`,
  `ptyWrite`, screen scraping, and generic shell execution are never offered by
  the capability list. The CLI has no key-injection subcommand.
- A capability list only advertises operations the backend actually accepts
  for that caller and channel. Private methods are never listed. If
  `public_ops` is absent or empty, consumers must treat all new operations as
  `unsupported` rather than retrying or treating it as an auth failure.
- Old clients must ignore added response fields. A breaking change needs a new
  major version.

## Operations in the 0P draft

All operations below are internal prototypes. Only a human UI may toggle orchestration, take over a worker or decide an approval. Never register those actions as CLI or MCP tools.

| Operation | Params | Result | Notes |
|---|---|---|---|
| `control.getState` | none | `WorkspaceControlState` | Read bound Space state. |
| `control.setEnabled` | `{expectedRevision: integer, activationEpoch: integer, enabled: boolean}` | `WorkspaceControlState` | Requires `manage`. Increments `revision`; increments `activationEpoch` on transition. |
| `agent.list` | none | `{workers: WorkerSummary[]}` | Filtered to bound Space. |
| `agent.status` | `{tabName: string}` | `WorkerSummary` | Exact `tabName` match; ambiguity is `conflict` (`ambiguous_tab`). |
| `agent.assign` | `{tabName: string, taskId: string, expectedWorkerRevision: integer, idempotencyKey: string, approvalId: string \| null}` | `{runId: string, taskId: string, workerRevision: integer}` | Requires `assign`, orchestration ON, and a matching approval when delegating a new run; missing approval is `forbidden` `approval_required`. Rejects OFF and stale target. |
| `agent.stop` | `{runId: string, ptyGeneration: integer, expectedRevision: integer, approvalId: string}` | `{runId: string, stopped: boolean}` | Requires `stop` and human approval; targets only the confirmed PTY generation. |
| `agent.takeover` | `{runId: string, expectedRevision: integer}` | `{runId: string, workerRevision: integer, control: "human"}` | Requires `takeover`; increments revision and cancels pending assignments. |
| `task.report` | `{taskId: string, runId: string, status: "working" \| "reported" \| "failed", summary: string}` | `{accepted: true}` | Worker identity only; may report only its own task. Never promotes to `completed`. |
| `approval.decide` | `{approvalId: string, decision: "allow" \| "deny", expectedRevision: integer, activationEpoch: integer}` | `{approvalId: string, resolved: boolean}` | Requires `approve`; one-time, expires, rejected after scope/epoch change. |

## Host-assigned identities

Caller identity is derived from the authenticated control channel; identity
fields in a payload are ignored and, if present with a conflicting value,
rejected with `invalid_params`.

```json
{
  "source": "desktop | web",
  "hostId": "host-id-assigned-by-host",
  "spaceId": "space-id-assigned-by-host",
  "deviceId": "web-only-verified-device",
  "documentId": "web-only-verified-document",
  "grantEpoch": 7,
  "permissions": ["view", "manage", "approve", "takeover", "assign", "stop"],
  "readOnly": false
}
```

`deviceId`, `documentId`, and `grantEpoch` exist for `/app` web sessions and
are verified from the relay session. For desktop they may be absent. Host
verifies the pane, generation, device, document, grant epoch, and Space
membership on every call.

Worker identity is created by the host at spawn and bound to the run:

```json
{
  "runId": "run-uuid",
  "taskId": "task-uuid",
  "parentRunId": "run-coordinator-uuid",
  "hostId": "host-id",
  "spaceId": "space-id",
  "tabName": "backend",
  "paneId": "pane-id",
  "ptyGeneration": 3,
  "provider": "claude-code",
  "role": "worker",
  "workerRevision": 1
}
```

`tabName` is an address for humans and coordinators, not proof of identity.
Renaming updates the display label and invalidates approvals showing the old name.
Running tasks stay attached to the same run. A reused name cannot inherit the old binding. Contracts/approvals bind to `runId`,
`taskId`, `paneId`, `ptyGeneration`, and revision, never to focus or tab name
alone.

## Workspace control state

```json
{
  "hostId": "host-id",
  "spaceId": "space-id",
  "enabled": false,
  "revision": 0,
  "activationEpoch": 0,
  "updatedAt": "2026-12-21T15:00:00Z"
}
```

- `enabled` defaults to `false` and is per Space.
- `revision` increments on changes to preferences.
- `activationEpoch` increments each time `enabled` changes. OFF→ON and
  ON→OFF both increment it. Pending approvals bound to an older epoch are
  cancelled/rejected. OFF stops Terax orchestration only; already running
  worker processes may continue, but no new assignment/spawn is accepted
  while OFF.

## Error envelope

Errors are operation-level failures, distinct from protocol/transport errors.
Do not leak paths, tokens, environment, or content from another Space.

```json
{
  "ok": false,
  "error": {
    "code": "forbidden",
    "detail": "orchestration_off",
    "message": "orchestration is disabled for this space",
    "retryable": false
  }
}
```

Stable error codes in the 0P draft:

| Code | Meaning | Examples |
|---|---|---|
| `no_context` | No authenticated caller/pane/Space context. | Request without identity, stale process token, external process with no installed grant. No fallback to active window. |
| `forbidden` | Caller lacks permission or scope. | `read_only`, `cross_scope`, `orchestration_off`, `worker_scope`, `revoked_skill`, `approval_required`. |
| `unsupported` | Operation not offered/supported by this channel or capability list. | New op when `public_ops` absent; web-only operation on a read-only channel; non-existent method. |
| `invalid_params` | Malformed/missing/type-invalid params or conflicting identity claims. | Missing `expectedRevision`, non-integer `revision`, client-supplied `spaceId`. |
| `not_found` | Target does not exist in bound scope. | `worker_not_found`, `approval_not_found`. |
| `conflict` | Ambiguous or conflicting operation. | `ambiguous_tab` (duplicate tab names), idempotency key reused with different content. |
| `stale_context` | Revision, activation epoch, tab, pane, generation, or boot identity is outdated. | Old `expectedRevision`; approval from previous epoch; closed/reused tab; wrong `ptyGeneration`. |
| `approval_denied` | Human denied the approval. | `decision: "deny"`. |
| `approval_expired` | Approval window passed or was cancelled. | Decision after expiry, scope revoked, requests after OFF→ON. |
| `cancelled` | Request was cancelled before completion. | Disconnect, navigation, permission revoked. |
| `timeout` | Action sent but result not known. | UI/host deadline; caller must re-check state, never auto-retry mutations. |

Network/transport failures are separate and must not be mapped to an operation
error code that implies the mutation happened or did not happen.

## OFF semantics and stale checks

1. Default OFF: `control.getState` returns `enabled:false`, `revision:0`,
   `activationEpoch:0`.
2. Enabling from desktop or web requires `manage` for the bound Space.
   Enabling Space A must leave Space B OFF.
3. With OFF, `agent.assign`, spawn, and new approvals are rejected with
   `forbidden` detail `orchestration_off`. Existing running workers are not
   killed by OFF.
4. `control.setEnabled` requires `expectedRevision` and `activationEpoch`. Stale value yields
   `stale_context`.
5. Every ON/OFF transition increments `activationEpoch`; approvals and pending
   requests carry it and are rejected with `stale_context` or
   `approval_expired` after a transition.
6. Closing a tab, PTY generation change, or local restart invalidates
   old bindings; actions fail with `stale_context`, and a reused tab name never
   re-binds an old task.
7. Cross-Space or cross-host targets are denied before any lookup of the other
   Space's data (`forbidden` detail `cross_scope`).

## CLI and client behavior

- CLI JSON output stays on stdout; errors on stderr with a stable JSON
  envelope and non-zero exit. The CLI accepts no keystroke injection flags.
- The CLI/SDK uses the same caller context inherited from the terminal pane;
  external processes require an installed grant or receive `no_context`.
- Clients check `capabilities`/`public_ops` before calling a new operation;
  denied or unlisted operations are shown as unavailable, not retried.
- On `timeout` or dropped connection after send, clients must issue a read
  (`control.getState`/`agent.status`) and must not automatically retry a
  mutation. Idempotency keys are per worker/action and reuse with different
  content is `conflict`.
