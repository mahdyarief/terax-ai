# Who may do what

Permissions come from the authenticated channel, never from a payload.

## Programs in a terminal

The host decides from the pane and its process; see
[contract.md](contract.md#operations) for the operations of each group.

| Caller | Workspace | Coordinator | Worker |
|---|---|---|---|
| Terminal in a local Space | yes | no | no |
| Coordinator terminal, orchestration and MCP ON | yes | yes | no |
| Running worker, orchestration and MCP ON | yes | no | yes |
| Private terminal, or a remote Space | no | no | no |

A worker that was marked complete, or that a person took over, has no worker
operations. A coordinator only sees workers launched while it was bound.

## People

These actions exist only in the panels, never as a tool or a command. The
desktop window that shows the Space has all of them. A paired browser needs the
grant for that device and Space; every grant is off by default, and access to
the app alone gives none.

| Grant | Allows |
|---|---|
| `view` | See the workers. Every worker action below needs it too. |
| `manage` | Turn orchestration ON or OFF, edit the team settings, bind the coordinator. |
| `assign` | Prepare workers and send them messages. |
| `approve` | Approve a launch. Loading coordinator proposals needs `assign` and `approve`. |
| `takeover` | Take control of a worker. |
| `stop` | Stop a worker and answer a stop request. |
| `cliDecisions` | Answer permission questions of agent CLIs. |
| `usageRead`, `usageQuota` | See usage; also see quotas. |

Turning orchestration OFF or ON cancels waiting proposals and approvals.
Running workers keep running.
