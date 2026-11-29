//! File transfers for the web app: their own rate budget, the staging
//! uploads, and the sweeper that removes idle or orphaned staging folders.
//!
//! Transfers never touch the per-device command limiter: a 1 GB upload uses
//! hundreds of chunk requests, and the app's own commands must keep working
//! (and must not 429) while it runs.

use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use super::audit::RateLimiter;
use super::download::DownloadGrants;
use super::sessions::SessionManager;
use super::upload::UploadState;
use crate::modules::web_remote::devices::DeviceStore;

/// Chunk (and other transfer) requests per 10 s per device.
pub const TRANSFER_RATE_MAX_CALLS: usize = 64;
pub const TRANSFER_SWEEP_INTERVAL: Duration = Duration::from_secs(60);

pub struct Transfers {
    pub uploads: Arc<UploadState>,
    pub downloads: Arc<DownloadGrants>,
    /// Chunk and download requests have their own budget, separate from the
    /// command one.
    pub rate: RateLimiter,
}

impl Transfers {
    pub fn new(uploads: Arc<UploadState>, downloads: Arc<DownloadGrants>) -> Self {
        Self {
            uploads,
            downloads,
            rate: RateLimiter::with_limit(TRANSFER_RATE_MAX_CALLS),
        }
    }

    /// Whether this device may make another transfer request now.
    pub fn allow_request(&self, device_id: &str) -> bool {
        self.rate.check(device_id)
    }
}

/// Every minute: drop uploads idle past the timeout or whose session ended,
/// and abort the uploads of a device that lost its `app` grant. The listener
/// stop clears every staging folder.
pub fn spawn_sweeper(
    transfers: Arc<Transfers>,
    sessions: Arc<SessionManager>,
    devices: Arc<DeviceStore>,
    mut stop: watch::Receiver<bool>,
) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(TRANSFER_SWEEP_INTERVAL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = tick.tick() => {
                    transfers
                        .uploads
                        .sweep(Instant::now(), &|session| sessions.has_session(session));
                    for device in transfers.uploads.devices() {
                        if !devices.has_app(&device) {
                            transfers.uploads.abort_device(&device);
                        }
                    }
                }
                _ = stop.changed() => {
                    if *stop.borrow() {
                        break;
                    }
                }
            }
        }
        transfers.uploads.clear_all();
    });
}
