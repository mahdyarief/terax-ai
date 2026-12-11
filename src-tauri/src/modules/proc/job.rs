//! Windows Job Object with KILL_ON_JOB_CLOSE for child process trees.
//! Dropping the handle kills the whole tree, the only reliable orphan guard
//! on Windows.
//!
//! The implementation lives in `terax-pty-core` (the PTY engine owns the
//! same guard for its shells); this module re-exports it under the path
//! the app has always used.

pub use terax_pty_core::job::ProcessJob;
