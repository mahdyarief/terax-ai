//! Showing a live PTY in a window: the window takes the lease and gets the
//! history to rebuild its terminal from. Nothing is moved; the process and its
//! output stream stay where they are.
//!
//! The logic is generic over [`Target`] so it can be tested without a real
//! pseudoconsole, and so the Tauri commands stay thin wrappers.

use std::collections::HashMap;
use std::sync::Arc;

use super::attachment::Attachment;
use super::replay::{ReplayError, ReplayEvent};
use super::session::Session;

/// One live terminal, reduced to what a view needs.
pub(super) trait Target {
    fn attachment(&self) -> Attachment;
    fn install(&self, attachment: Attachment);
    /// Retained history plus the live-stream offset it ends at; rebases the
    /// output stream there so a rebuilt view neither repeats nor misses bytes.
    fn snapshot(&self) -> Result<(Vec<ReplayEvent>, u64), ReplayError>;
    fn size(&self) -> (u16, u16);
}

pub(super) struct Replay {
    pub pty_id: u32,
    pub cols: u16,
    pub rows: u16,
    pub token: u64,
    pub epoch: u64,
    /// Offset of the first live data frame after `events`.
    pub stream_offset: u64,
    pub events: Vec<ReplayEvent>,
}

impl Target for Session {
    fn attachment(&self) -> Attachment {
        self.attachment.read().unwrap().clone()
    }

    fn install(&self, attachment: Attachment) {
        self.replace_attachment(attachment);
    }

    fn snapshot(&self) -> Result<(Vec<ReplayEvent>, u64), ReplayError> {
        Session::snapshot_history(self)
    }

    fn size(&self) -> (u16, u16) {
        Session::size(self)
    }
}

fn replay_error(error: ReplayError) -> String {
    match error {
        ReplayError::Truncated => "terminal history is incomplete".into(),
        ReplayError::InvalidCheckpoint => "checkpoint is ahead of the recorded history".into(),
    }
}

/// Gives `to` the lease of each terminal and returns the history its view
/// replays. All or nothing: every terminal is found before any changes.
pub(super) fn view(
    targets: &HashMap<u32, Arc<dyn Target>>,
    ids: &[u32],
    to: &str,
    mint: &mut dyn FnMut() -> u64,
) -> Result<Vec<Replay>, String> {
    let mut staged = Vec::with_capacity(ids.len());
    for id in ids {
        let target = targets.get(id).ok_or_else(|| format!("no terminal {id}"))?;
        let next = target.attachment().view(Arc::from(to), mint());
        staged.push((*id, target, next));
    }
    let mut replays = Vec::with_capacity(staged.len());
    for (id, target, next) in staged {
        let (events, stream_offset) = target.snapshot().map_err(replay_error)?;
        let (cols, rows) = target.size();
        replays.push(Replay {
            pty_id: id,
            cols,
            rows,
            token: next.token(),
            epoch: next.epoch(),
            stream_offset,
            events,
        });
        target.install(next);
    }
    Ok(replays)
}

pub(super) fn view_in(
    state: &super::PtyState,
    ids: &[u32],
    to: &str,
) -> Result<Vec<Replay>, String> {
    let targets: HashMap<u32, Arc<dyn Target>> = {
        let sessions = state.sessions.read().unwrap();
        ids.iter()
            .map(|id| {
                sessions
                    .get(id)
                    .map(|session| (*id, session.clone() as Arc<dyn Target>))
                    .ok_or_else(|| format!("no terminal {id}"))
            })
            .collect::<Result<_, _>>()?
    };
    let mut mint = || {
        state
            .next_token
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    };
    view(&targets, ids, to, &mut mint)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::pty::replay::ReplayLog;
    use std::sync::Mutex;

    struct Fake {
        attachment: Mutex<Attachment>,
        replay: Mutex<ReplayLog>,
        /// Live-stream offset, as the session's output queue would hold it.
        stream: Mutex<u64>,
        size: (u16, u16),
    }

    impl Fake {
        fn new(host: &str, token: u64, cols: u16, rows: u16) -> Arc<Self> {
            Arc::new(Self {
                attachment: Mutex::new(Attachment::new(Arc::from(host), token)),
                replay: Mutex::new(ReplayLog::new(cols, rows)),
                stream: Mutex::new(0),
                size: (cols, rows),
            })
        }

        fn output(&self, bytes: &[u8]) {
            let _ = self.replay.lock().unwrap().push_output(bytes);
        }
    }

    impl Target for Fake {
        fn attachment(&self) -> Attachment {
            self.attachment.lock().unwrap().clone()
        }
        fn install(&self, attachment: Attachment) {
            *self.attachment.lock().unwrap() = attachment;
        }
        fn snapshot(&self) -> Result<(Vec<ReplayEvent>, u64), ReplayError> {
            let log = self.replay.lock().unwrap();
            let offset = log.output_bytes();
            *self.stream.lock().unwrap() = offset;
            Ok((log.replay_all()?, offset))
        }
        fn size(&self) -> (u16, u16) {
            self.size
        }
    }

    fn targets(fake: &Arc<Fake>) -> HashMap<u32, Arc<dyn Target>> {
        let mut map: HashMap<u32, Arc<dyn Target>> = HashMap::new();
        map.insert(1, fake.clone());
        map
    }

    #[test]
    fn a_new_view_attaches_an_unlisted_pty_from_its_snapshot() {
        // A shell no layout names (or names under another window) is viewed
        // straight from its history: nothing has to be prepared or detached.
        let fake = Fake::new("main", 7, 80, 24);
        fake.output(b"abc");
        let map = targets(&fake);
        let mut next = 40;
        let mut mint = || {
            next += 1;
            next
        };
        let replays = view(&map, &[1], "space-a", &mut mint).expect("view");
        assert!(matches!(&replays[0].events[0], ReplayEvent::Output { bytes } if bytes == b"abc"));
        assert_eq!(replays[0].stream_offset, 3);
        assert!(fake.attachment().authorizes("space-a", replays[0].token, replays[0].epoch));
        assert!(!fake.attachment().authorizes("main", 7, 0));
    }

    #[test]
    fn a_view_that_reloads_reattaches_the_same_ptys() {
        let fake = Fake::new("relay", 7, 80, 24);
        fake.output(b"before");
        let map = targets(&fake);
        let mut next = 40;
        let mut mint = || {
            next += 1;
            next
        };
        let first = view(&map, &[1], "relay", &mut mint).expect("view");
        fake.output(b" after");
        // The page reloads: same label, same PTY, all of its output.
        let again = view(&map, &[1], "relay", &mut mint).expect("view again");
        assert_eq!(again[0].pty_id, first[0].pty_id);
        let replayed: Vec<u8> = again[0]
            .events
            .iter()
            .flat_map(|event| match event {
                ReplayEvent::Output { bytes } => bytes.clone(),
                _ => Vec::new(),
            })
            .collect();
        assert_eq!(replayed, b"before after");
        assert!(fake.attachment().authorizes("relay", again[0].token, again[0].epoch));
        assert!(!fake.attachment().authorizes("relay", first[0].token, first[0].epoch));
    }

    #[test]
    fn a_view_is_all_or_nothing() {
        let fake = Fake::new("main", 7, 80, 24);
        let map = targets(&fake);
        let mut mint = || 99;
        assert!(view(&map, &[1, 2], "space-a", &mut mint).is_err());
        assert!(fake.attachment().authorizes("main", 7, 0), "nothing changed");
    }
}
