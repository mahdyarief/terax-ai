pub mod agent;
// Keep the prototype out of production until the approved PTY launcher consumes it.
#[cfg(test)]
mod agent_adapters;
pub mod agent_command;
pub mod agent_events;
pub mod agent_json;
mod agent_notification;
pub mod agent_resume;
pub mod agent_state;
pub mod ai;
pub mod ai_sessions;
#[cfg(target_os = "macos")]
pub mod app_menu;
#[cfg(feature = "bench")]
pub mod bench;
pub mod control;
pub mod explorer;
pub mod fs;
pub mod git;
pub mod history;
pub mod ipc_body;
pub mod legacy_store;
pub mod lsp;
pub mod net;
pub mod palette;
pub mod proc;
pub mod pty;
pub mod runtime;
pub mod scm;
pub mod secrets;
pub mod settings;
pub mod shell;
pub mod state_stream;
pub(crate) mod stream_admission;
pub mod updater;
pub mod vibrancy;
pub mod window_presentation;
pub mod workspace;
pub(crate) mod workspace_state;
pub mod live_server;
pub mod remote;
pub mod remote_access;
pub mod remote_agent;
pub mod sysmon;
pub(crate) mod web_remote;

#[cfg(test)]
#[path = "ssh_commands_guard_tests.rs"]
mod ssh_commands_guard_tests;
#[cfg(test)]
#[path = "workspace_guard_tests.rs"]
mod workspace_guard_tests;
