//! The id arithmetic hosted terminals live by, shared by the Unix host
//! client (`hosted`) and its non-Unix twin (`hosted_unsupported`), so the
//! mapping exists once and both builds agree on it.

use terax_remote_protocol::message::PtyId;

/// The app ids hosted terminals live in: `HOST_ID_BASE` and up, never taken
/// by the in-process counter, so a host id can never collide with a live
/// in-process terminal (and overwrite it). Every app id stays below the
/// stream's `RESUME_FLAG` (bit 31), which the ack wire reserves.
const HOST_ID_BASE: u32 = super::wire::RESUME_FLAG >> 1;

/// The app id a host's wire id is keyed under: the base plus the wire id.
/// A wire id at or past the base cannot be keyed this way.
pub(super) fn app_id(wire: PtyId) -> Result<u32, String> {
    u32::try_from(wire)
        .ok()
        .filter(|wire| *wire < HOST_ID_BASE)
        .map(|wire| HOST_ID_BASE + wire)
        .ok_or_else(|| format!("the host minted terminal id {wire}, too large for this app"))
}

/// The wire id an app id names, when the app id is in the hosted range.
pub(super) fn wire_id(id: u32) -> Option<PtyId> {
    (id >= HOST_ID_BASE).then(|| PtyId::from(id - HOST_ID_BASE))
}

/// The missing ids a view may join from the host: those whose shell the host
/// still lists as open. Any other id (an exited shell, or one saved under an
/// id this build does not map to the host) is simply gone.
pub(super) fn attachable(missing: &[u32], open: &[PtyId]) -> Vec<u32> {
    missing
        .iter()
        .copied()
        .filter(|id| wire_id(*id).is_some_and(|wire| open.contains(&wire)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_and_wire_ids_round_trip_in_their_own_range() {
        // Hosted ids live at 1 << 30 and up; in-process ids stay below it.
        assert_eq!(app_id(1).unwrap(), HOST_ID_BASE + 1);
        assert_eq!(wire_id(app_id(1).unwrap()), Some(PtyId::from(1u32)));
        assert_eq!(wire_id(1), None, "an in-process id names no host shell");
        assert!(app_id(PtyId::from(HOST_ID_BASE)).is_err());
        // The largest hosted id still fits the ack wire, whose bit 31 is
        // the resume flag: an id at or above it is refused by the frontend.
        let largest = app_id(PtyId::from(HOST_ID_BASE - 1)).unwrap();
        assert!(largest < super::super::wire::RESUME_FLAG, "{largest}");
    }

    #[test]
    fn a_view_joins_only_the_shells_the_host_still_holds() {
        let held = app_id(3).unwrap();
        let gone = app_id(4).unwrap();
        // Saved by the build that keyed hosted ids at 1 << 31: it maps to a
        // wire id the host never minted.
        let stale = (1u32 << 31) + 3;
        assert_eq!(attachable(&[held, gone, stale, 7], &[PtyId::from(3u32)]), vec![held]);
    }
}
