pub mod agent;
pub mod agent_command;
pub mod agent_events;
pub mod agent_json;
pub mod agent_resume;
pub mod ai_sessions;
#[cfg(target_os = "macos")]
pub mod app_menu;
#[cfg(feature = "bench")]
pub mod bench;
pub mod control;
pub mod fs;
pub mod git;
pub mod history;
pub mod ipc_body;
pub mod live_server;
pub mod lsp;
pub mod net;
pub mod proc;
pub mod pty;
pub mod remote;
pub mod remote_agent;
pub mod runtime;
pub mod secrets;
pub mod shell;
pub mod spaces;
pub mod sysmon;
pub mod vibrancy;
pub mod web_remote;
pub mod window_presentation;
pub mod workspace;
#[cfg(test)]
mod workspace_guard_tests;

#[cfg(test)]
mod ssh_commands_guard_tests;
#[cfg(test)]
mod ssh_env_tests;
