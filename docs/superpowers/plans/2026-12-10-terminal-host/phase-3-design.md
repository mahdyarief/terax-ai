# Phase 3 design: host protocol v5

Status: draft for review, 2026-12-10 (round 1). No code. Written after reading
`plan.md` Phase 3, `src-tauri/crates/terax-remote-protocol/src/{message,handshake,frame}.rs`,
`src-tauri/src/modules/pty/{session,replay,queue,remote}.rs`,
`src-tauri/crates/terax-agent/src/{serve,pty}.rs`, and upstream's
`migration-v0.10` branch (see "Upstream, as of this round").

Phase 3 makes the agent's PTY set live as long as the host process instead of
one connection. Today `serve()` keeps its `Ptys` in a local and `close_all`s
them when stdin ends (`terax-agent/src/serve.rs:118,141`); the app's own
`Session` is a per-process object with an 8 MiB replay log. v5 gives both the
same small vocabulary: list, attach at a sequence number, detach, facts, and
one size controller per PTY. Nothing in v5 needs a new dependency: it is
MessagePack frames over the socket or pipe the agent already speaks.

## Upstream, as of this round

`git fetch … migration-v0.10` for that ref failed ("couldn't find remote ref"),
so `refs/remotes/upstream/migration-v0.10` is the stale ref the plan warned
about (tip `2e1a7f79`, "make native libghostty-vt the default terminal core").
What it does and does not contain:

- **State in Rust is happening, but not with this shape.** `terax-state` holds
  settings, workspace, explorer, SCM, history, agents and palette state behind a
  typed `Change { Replace | Entities }` stream with topic subscriptions
  (`terax-state/src/lib.rs`). That is a *push-everything* model built for the
  Solid/Specta bindings, not a per-PTY credit stream. v5 keeps credit for PTY
  bytes, because a terminal is the one place a dropped or reordered chunk is
  visible as corrupt text.
- **The PTY engine has not moved.** All of `modules/pty/*` is still inside the
  Tauri crate on that branch (`session.rs`, `hub.rs`, `native.rs`, …). Upstream's
  0.10 work on PTYs so far is `pty-transport-v2.md`: one multiplexed `terax-pty`
  pull stream per webview, an offset-tagged per-PTY credit window, and a process
  hub keyed by webview label. It is a transport rewrite with the same
  per-process ownership.
- **So there is no upstream "PTY lifetime independent of a webview" to copy
  yet.** Phase 3 and 4 here are free to define it, and must stay compatible with
  a later upstream that moves PTY state into `terax-state`: v5 messages are
  PTY-shaped, not window-shaped, and a `terax-state` host would only change what
  feeds `PtyFacts`.

## Types and commands

Everything below goes into `terax-remote-protocol` as optional, capability-
gated additions to v4. Both directions keep the existing frame codec
(`frame.rs`), the handshake (`handshake.rs`) and the MessagePack body.

### Handshake

`Hello` grows `capabilities: Vec<String>` (already present for v4; v5 adds
names, never removes one). The host announces:

| Capability | Means |
|---|---|
| `host.v1` | the process-wide PTY set: `HostList`, `PtyAttach`, `PtyDetach`, `PtyFacts`, `PtyClaimSize` |
| `host.replay` | `PtyData` carries `seq`, so `PtyAttach { after_seq }` is meaningful |
| `host.exit-memory` | an exited PTY stays listable, with its code and replay tail |

A client that asks for `host.v1` from a peer that did not announce it gets
`WireError::Protocol("this peer has no host mode (host.v1)")` — a clear
message, not a dropped connection. A v5 peer that sends a field this side does
not know is accepted: every new field is `#[serde(default)]` on a struct that
the codec already decodes leniently (`decode` takes named maps; an unknown key
is ignored by `rmp_serde`).

### Messages

Requests (`Call`), all answered through the existing `Request { id, call }` /
`Response` pair:

```rust
HostList;                                     // Reply::HostPtys(Vec<PtyInfo>)
PtyAttach { id: PtyId, after_seq: u64 };       // Reply::PtySnapshot(PtySnapshot)
PtyClaimSize { id: PtyId, cols: u16, rows: u16 }; // Reply::PtySize(PtySizeReply)
```

Unanswered envelopes, alongside `PtyWrite`, `PtyResize`, `PtyClose`,
`PtyCredit`:

```rust
PtyDetach { id: PtyId },
/// The terminal's title, cwd, agent and exit, pushed on change.
PtyFacts { id: PtyId, facts: PtyFacts },
```

and one changed field:

```rust
PtyData { id: PtyId, seq: u64, bytes: Vec<u8> },   // seq is new in v5
```

```rust
pub struct PtyInfo {
    pub id: PtyId,
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<String>,
    pub title: Option<String>,
    /// `claude`, `codex`, … as the hook protocol spells it.
    pub agent: Option<String>,
    /// Present when the shell ended; `code` is `None` when the host cannot
    /// know it (a child handed over in Phase 7, or a killed PTY).
    pub exit: Option<PtyExitInfo>,
    /// Clients attached right now; 0 means the output is filling the log
    /// with nobody watching.
    pub clients: u32,
    pub started_ms: u64,
}

pub struct PtySnapshot {
    pub id: PtyId,
    /// Sequence after the last retained event; live `PtyData` continues there.
    pub sequence: u64,
    pub cols: u16,
    pub rows: u16,
    /// Older output was evicted; the snapshot is the newest window only.
    pub truncated: bool,
    pub events: Vec<ReplayEvent>,     // the same replay events session.rs has
    pub facts: PtyFacts,
    /// An exited shell: the stream is already over, the client gets this and
    /// no `PtyExit` later.
    pub exit: Option<PtyExitInfo>,
}

pub struct PtyFacts {
    pub cwd: Option<String>,
    pub title: Option<String>,
    pub agent: Option<String>,
}

pub struct PtyExitInfo { pub code: Option<i32>, pub at_ms: u64, pub reason: Option<String> }
pub struct PtySizeReply { pub cols: u16, pub rows: u16, /// false when another client is the controller. pub applied: bool }
```

Ids stay `u64` (`crate::message::PtyId`) and belong to the host from v5 on
(Task 3.4): the host mints them and one `instance_id` that lives as long as the
host. A saved leaf's `ptyInstance` therefore names the host's run, which is what
lets Phase 5 match saved leaves to live shells.

### The attach sequence

`PtyAttach { id, after_seq }` answers `PtySnapshot`, then live data, in this
order, under one rule: **no `PtyData` for a PTY is sent to a client before its
snapshot reply.**

1. The host takes the PTY's replay log, notes `sequence = log.sequence()`, and
   copies the retained events. `after_seq == 0` means "everything you still
   have"; `after_seq > 0` means "from here", and `truncated` says whether the
   requested point was already evicted.
2. The reply is written. Only then is the client registered in the PTY's
   `clients` set.
3. Output produced after `sequence` is sent as `PtyData { seq }` under the
   existing credit window (`PTY_WINDOW` 1 MiB, `PTY_CHUNK` 64 KiB, and the
   queue's own 2 MiB pending bound). A client that never credits is detached
   after the same deadline v4 uses for a stalled reader, instead of holding the
   reader for a viewer that is gone.
4. Detaching (`PtyDetach`, the connection ending, or the credit deadline)
   removes the client only. The PTY keeps running and its output keeps filling
   the replay log.

`PtyExit` keeps today's fields and ordering: it follows every `PtyData` of that
PTY, and a client that attaches after the exit gets `PtySnapshot.exit` instead.

### What the host keeps for an exited shell

- Its `PtyInfo` (size, cwd, title, agent), its `PtyExitInfo`, and the tail of
  its replay log.
- No live stream: `PtyAttach` returns the snapshot with `exit: Some(..)` and no
  further frames.
- `PtyClose` on an exited PTY is a no-op that still answers `Unit`.
- The exited PTY (and its bytes) is dropped when the last client detaches **and**
  10 minutes have passed, or when the host stops. The window is the same grace
  Task 4.7 uses for a host whose app is gone, so the machine cannot fill with
  forgotten exit records.

### One size controller per PTY

The host holds `controller: Option<ClientId>` per PTY:

- **Claimed by input:** a `PtyWrite` (or a `PtyClaimSize`) from a client makes
  that client the controller.
- **Only the controller resizes:** `PtyResize` from any other client is ignored
  silently and answered with `PtySizeReply { applied: false, .. }` carrying the
  size that is in effect, so the client can letterbox or scroll instead of
  fighting. This is herdr's rule (`client_views.rs:647-734`) and the 2026-12-09
  decision: one shell has one size, and the view in use wins.
- **A controller that detaches** leaves `None`; the next resize or write must
  claim. Nothing keeps sizing a shell nobody watches.
- **The monitor never claims** unless its Fit switch is on (the stored
  `terax.monitor.fit`), because a phone that merely scrolled must not shrink a
  desktop pane.
- **A claim is explicit on purpose:** "focus" is not on the wire. A client that
  takes focus sends `PtyClaimSize` with the size it shows, which is one message
  and no extra state.

### Fixtures that freeze the format

- `crates/terax-remote-protocol/tests/fixtures/host-v5/` holds one committed
  `.msgpack` body per new message, produced once and never regenerated:
  `host-list.req`, `host-ptys.reply`, `pty-attach.req`, `pty-snapshot.reply`
  (running and exited), `pty-detach`, `pty-facts`, `pty-claim-size.req`,
  `pty-size.reply` (applied and not), `pty-data-seq`.
- Two tests read them: `the_v5_fixtures_decode_to_their_types` (byte-exact
  decode into the structs above) and `a_v5_fixture_still_round_trips`
  (decode → encode → decode is stable, so a field rename cannot pass silently).
- `a_v4_peer_is_refused_with_a_clear_message` and
  `an_unknown_optional_field_is_accepted` cover the two compatibility rules.
- CI keeps the previous release's `terax-agent` and runs the current client
  tests against it once a release exists (Task 3.6); until then the fixtures are
  the only freeze, and this note says so.

## Events

| Event | Direction | Payload |
|---|---|---|
| `PtyFacts` | host → every attached client | `{ id, facts }`; sent only on change (title, cwd, agent), coalesced at 100 ms like the hub's hidden-pane class |
| `PtyExit` | host → every attached client | `{ id, code, reason }`, after that PTY's last `PtyData` |
| `PtyData` | host → every attached client | `{ id, seq, bytes }`, under credit |
| `PtyDetach` | client → host | `{ id }`; no reply, and the client stops expecting frames |

The app-side surface does not change in Phase 3: `Session` still produces the
`terax:agent-signal` and `terax-pty://` stream a webview consumes. Phase 3
changes who owns the PTY, not what the webview sees.

## What gets deleted

- `terax-agent/src/serve.rs`: `close_all` on connection end **in host mode**
  (stdio mode keeps it until Phase 8). The `Ptys` local becomes the host's
  `Arc<Host>`; the connection owns a client id, not the terminals.
- The client-side "one PTY per connection, ids start at 1" assumption in
  `serve.rs`'s `PtyId` minting: ids come from the host (Task 3.4).
- `-1001` + Retry on a dropped connection (Phase 8 finishes this, but v5 already
  makes the shell survive it, so the UI copy changes here).
- The app's `pty/remote.rs` assumption that a server PTY dies with its
  connection: it keeps the terminal, it loses the view.

Nothing in `web_remote/app/policy.rs`, pairing, grants, Host/Origin checks or
CSP changes: the host is behind the app, and the app stays the only thing a
browser talks to.

## Replacement tests

| Today's behaviour (test) | v5 replacement |
|---|---|
| `serve.rs`: a dropped connection closes its PTYs (`contract.rs`) | `host.rs`: `a_dropped_connection_leaves_its_shell_running` — the shell outlives the connection and `HostList` still names it |
| `contract.rs`: ids are the client's, starting at 1 | `host.rs`: `the_host_mints_ids_and_one_instance_id` — two clients list the same ids; a restart of a client does not change them |
| `session.rs`: `output_arrives_in_order_and_the_exit_frame_follows_every_data_frame` | `host.rs`: `attach_delivers_the_tail_then_the_live_stream_without_a_gap` — snapshot then `PtyData` with continuous `seq` |
| `session.rs`: `output_before_the_receiver_attaches_is_held_not_dropped` | `host.rs`: `output_produced_while_nobody_is_attached_is_in_the_snapshot` |
| `replay.rs`: the 8 MiB / 65 536 event bounds | `host.rs`: `the_host_keeps_the_same_replay_bounds` (same constants, asserted against `ReplayLog`) |
| — (nothing today) | `host.rs`: `an_exited_shell_stays_listable_with_its_code` and `an_exited_shell_is_forgotten_after_the_grace` |
| — (nothing today) | `client_views.rs`: `the_second_client_size_changes_nothing_until_it_types`, `input_claims_the_size`, `a_detached_controller_leaves_the_next_claim_available` |
| `message.rs`: `every_call_round_trips`, `every_reply_round_trips` | extended with the v5 variants, plus the frozen fixtures above |

## Risks

- **Two replay logs.** The host keeps 8 MiB per PTY and, until Phase 5, the app
  keeps its own. Phase 5 fills the app's copy from `PtySnapshot`; until then a
  hosted PTY can cost twice the memory. Measure the idle and ten-shell numbers
  in Phase 4 before choosing to shrink the app-side log.
- **Sequence numbers are the one irreversible decision.** `PtyData.seq` must be
  the replay log's sequence from the first release, or a later attach cannot
  resume; the fixtures exist to keep it.
- **A slow client** must be detached, not allowed to stall the reader: the
  credit window bounds bytes, and the deadline bounds time.
- **Facts on change** can flood a pathological title-changing program; the
  coalescing class above (100 ms) is the bound, and it must be asserted.
- **Upstream drift.** If `terax-state` grows a PTY topic before Phase 3 lands,
  `PtyFacts` becomes a projection of it and `PtyList` a query; `PtyData`,
  credit, `PtyAttach` and size control stay as designed here.
