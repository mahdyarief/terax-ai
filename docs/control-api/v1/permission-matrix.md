# Permission Matrix — Temporary 0P Draft

Status: temporary 0P draft, not frozen. Refine after the 0P prototype proves
real desktop and `/app` flows.

Caller permissions are derived from the authenticated channel and the verified
grant. They are never accepted from the payload. Host, Space, pane, device,
document, grant epoch, and Space membership are revalidated on every operation.

Legacy app access alone grants no orchestration permissions. Check each permission independently.

## Permission actions

| Action | Description |
|---|---|
| `view` | Read bound Space control state and workers allowed in scope. |
| `manage` | Toggle orchestration ON/OFF for the bound Space. |
| `approve` | Allow/deny spawn, stop, and other approval-gated actions. |
| `takeover` | Move a worker to human control; cancels pending assignments. |
| `assign` | Create/assign tasks to a worker and request delegation. |
| `stop` | Stop a confirmed worker PTY generation with approval. |
| `reportOwn` | Worker reports its own task status. |
| `controlSelf` | Desktop-only host/device settings not covered by orchestration. |

## Desktop vs web matrix

Desktop = authenticated local desktop session (human or desktop UI channel).
Web = `/app` session with verified `deviceId`, `documentId`, `grantEpoch`, and
relay-bound Space.

| Operation | Required action | Desktop manage | Desktop read-only | Web manage | Web read-only | Worker (run-scoped) |
|---|---|---|---|---|---|---|
| `control.getState` | `view` | allow | allow | allow | allow | deny (`forbidden` `worker_scope`) |
| `agent.list` | `view` | allow (bound Space only) | allow | allow (bound Space only) | allow | deny (`worker_scope`) |
| `agent.status` | `view` | allow | allow | allow | allow | allow own run/task only |
| `control.setEnabled` | `manage` | allow | deny (`read_only`) | allow (bound Space only) | deny (`read_only`) | deny (`worker_scope`) |
| `agent.assign` | `assign` | allow with approval, ON | deny | allow with approval, ON | deny | deny (no delegation by worker in 0P) |
| `approval.decide` | `approve` | allow | deny | allow | deny | deny (agents cannot self-approve) |
| `agent.takeover` | `takeover` | allow | deny | allow if grant includes `takeover` | deny | deny |
| `agent.stop` | `stop` | allow with approval | deny | allow with approval if grant includes `stop` | deny | deny |
| `task.report` | `reportOwn` | deny (not worker identity) | deny | deny | deny | allow own `taskId`/`runId` only; otherwise `forbidden` |
| host/device settings writes | `controlSelf` | allow | deny | deny (`unsupported` `desktop_only`) | deny (`unsupported` `desktop_only`) | deny |
| keystroke/PTY write | n/a | never offered | never offered | never offered | never offered | never offered |

Notes:

- Desktop read-only, web read-only, and a web grant missing `manage`/`approve`/
  `takeover`/`stop` receive `forbidden` with a specific detail
  (`read_only`, `missing_permission`) or `unsupported` if the operation is not
  offered on that channel. The capability list reflects this: a denied
  operation is not listed for that caller.
- Web sessions are bound to their Space by the verified session. Calling an
  operation for another Space or specifying another `hostId`/`spaceId` in the
  payload is `forbidden` (`cross_scope`) before reading the other Space.
- Desktop and web with equal grants must be able to complete the same 0P
  orchestration flow (toggle A ON, keep B OFF, one approval, spawn two
  workers). If web lacks a grant, show the reason instead of hiding the fact
  that the operation exists.
- A worker's agent loop is not a human approval source. Agents cannot enable
  themselves, create profiles, approve actions, or access private terminals.
- Revoking a grant/device/grant epoch immediately invalidates pending
  approvals and requests (`cancelled` or `approval_expired`; new calls
  `forbidden` `revoked`). OFF→ON invalidates older approvals by epoch even
  when the same caller is still connected.

## Stale and OFF cases

| Case | Expected result |
|---|---|
| `control.setEnabled` with old `expectedRevision` | `stale_context`; state unchanged. |
| Approval decided after `activationEpoch` changed (OFF→ON or ON→OFF) | `stale_context` or `approval_expired`; no side effect. |
| Approval showing an old name, closed tab or old `ptyGeneration` | `stale_context`; old binding not reused. |
| Same tab name reused for a new run | New run identity only; old actions `stale_context`. |
| Request targeting another Space/host | `forbidden` `cross_scope`; no leak of target state. |
| Orchestration OFF: assign/spawn/new approval | `forbidden` `orchestration_off`; existing workers keep running. |
| Orchestration OFF: `control.getState` | Allowed; returns `enabled:false`, current revision/epoch. |
| Orchestration OFF then ON with new caller | `revision` and `activationEpoch` increment; old approvals rejected. |

## Worker identity cases

| Case | Expected result |
|---|---|
| Worker reports its own task | Allowed; status `working`/`reported`/`failed`; never auto-`completed`. |
| Worker reports another task/run | `forbidden` `worker_scope`. |
| Worker tries to enable/approve/takeover/assign | `forbidden` `worker_scope`. |
| Coordinator completes task | Requires coordinator or human verification distinct from worker (not a worker self-report). |
| Missing identity context | `no_context`; no fallback to active window/focus. |

## Failure semantics

| Failure | Code | Client behavior |
|---|---|---|
| Missing/expired authenticated context | `no_context` | Do not fall back to active window or token; prompt grant/install. |
| Malformed/extra identity claim params | `invalid_params` | Do not retry blindly; report validation error. |
| Operation unlisted/not supported for channel | `unsupported` | Hide or disable; do not call backend hoping for a different result. |
| Denied permission / read-only / revoked | `forbidden` | Show reason; no auto-retry. |
| Duplicate tab name | `conflict` (`ambiguous_tab`) | Choose explicit worker/rename; never guess from focus. |
| Idempotency key reused with different content | `conflict` | Treat as contradiction; do not overwrite. |
| Timeout/disconnect after mutation send | `timeout` or transport error | Result unknown; re-read state; never auto-repeat mutation. |
| Approval denied | `approval_denied` | Report denied; no side effect. |
| Approval expired/cancelled | `approval_expired` | Request fresh approval; old one unusable. |
| Request cancelled by navigation/disconnect/revocation | `cancelled` | Drop pending UI state; revalidate on reconnect. |
