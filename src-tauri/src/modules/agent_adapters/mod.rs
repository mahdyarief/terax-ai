//! Turns a resolved agent into the exact process a worker starts.
//!
//! Pure argv construction: nothing here spawns a process and no step goes
//! through a shell. Program, arguments and environment come only from the
//! owner's settings; a request adds the model and the brief, each as its own
//! argument. There is no terminal key injection.

use std::fmt;
use std::path::Path;

use serde::Serialize;
use terax_state::settings::AgentBrief;

use crate::modules::agent_command::ResolvedAgent;
use crate::modules::lsp;

// Windows caps a process command line at 32767 UTF-16 units, so keep the
// single brief argument well below that on its own.
const MAX_BRIEF_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdapterError {
    InvalidBrief,
    InvalidExecutable,
    InvalidModel,
    ModelUnsupported,
    Unavailable,
}

impl fmt::Display for AdapterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidBrief => "invalid brief",
            Self::InvalidExecutable => {
                "unsupported_command: a worker needs a program name or an absolute path to a \
                 program that starts without a shell"
            }
            Self::InvalidModel => "invalid_params",
            Self::ModelUnsupported => "model_unsupported",
            Self::Unavailable => "CLI unavailable",
        })
    }
}

impl std::error::Error for AdapterError {}

/// Everything the owner reviews and the PTY starts. Serialized whole into the
/// approval digest, so any change after the review refuses the approval.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Launch {
    /// The command as the owner wrote it, for display.
    pub command: String,
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    /// The person pastes the brief; it is not in `argv`.
    pub manual: bool,
}

pub fn launch(
    agent: ResolvedAgent,
    model: Option<&str>,
    brief: &str,
) -> Result<Launch, AdapterError> {
    check_model(&agent, model)?;
    let manual = agent.brief == AgentBrief::Manual;
    validate_brief(brief, manual)?;
    let mut argv = vec![agent.program];
    argv.extend(agent.args);
    if let (Some(flag), Some(model)) = (agent.model_flag, model) {
        argv.extend([flag, model.to_string()]);
    }
    match agent.brief {
        AgentBrief::Argument => argv.push(brief.to_string()),
        AgentBrief::Flag { flag } => argv.extend([flag, brief.to_string()]),
        AgentBrief::Manual => {}
    }
    Ok(Launch {
        command: agent.command,
        argv,
        env: agent.env,
        manual,
    })
}

pub fn check_model(agent: &ResolvedAgent, model: Option<&str>) -> Result<(), AdapterError> {
    match model {
        Some(model) if !valid_model(model) => Err(AdapterError::InvalidModel),
        Some(_) if agent.model_flag.is_none() => Err(AdapterError::ModelUnsupported),
        _ => Ok(()),
    }
}

/// A leading dash would reach the agent CLI as an option.
pub fn valid_model(model: &str) -> bool {
    (1..=64).contains(&model.len())
        && !model.starts_with('-')
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:/[]-".contains(&b))
}

/// Shape only; the owner's settings decide which ids exist.
pub fn valid_agent_id(id: &str) -> bool {
    id.len() <= 64
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The absolute program to start. A relative path would depend on where Terax
/// itself runs, and Windows starts `.cmd` and `.bat` files through a shell.
/// `path` is the PATH the owner's command sets, which a shell also uses for
/// the lookup. Without one it is the login shell's PATH, as in the launcher.
pub fn executable(program: &str, path: Option<&str>) -> Result<String, AdapterError> {
    executable_in(program, path.or(lsp::login_path()))
}

fn executable_in(program: &str, search: Option<&str>) -> Result<String, AdapterError> {
    let path = Path::new(program);
    if path.components().count() != 1 && !path.is_absolute() {
        return Err(AdapterError::InvalidExecutable);
    }
    // An empty or relative entry would mean the folder Terax runs in.
    let search = search.and_then(|path| {
        std::env::join_paths(std::env::split_paths(path).filter(|dir| dir.is_absolute()))
            .ok()?
            .into_string()
            .ok()
    });
    let found =
        lsp::resolve_binary_in(program, search.as_deref()).ok_or(AdapterError::Unavailable)?;
    let native = !cfg!(windows)
        || found
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("com"));
    found
        .to_str()
        .filter(|_| native && found.is_absolute())
        .map(str::to_owned)
        .ok_or(AdapterError::InvalidExecutable)
}

fn validate_brief(brief: &str, manual: bool) -> Result<(), AdapterError> {
    // shortcut: a leading '-' is rejected instead of using a '--' separator,
    // check every agent accepts '--' before relaxing this.
    let invalid = brief.trim().is_empty()
        || brief.len() > MAX_BRIEF_BYTES
        || (brief.starts_with('-') && !manual)
        || brief
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'));
    if invalid {
        return Err(AdapterError::InvalidBrief);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(brief: AgentBrief, model_flag: Option<&str>) -> ResolvedAgent {
        ResolvedAgent {
            command: "A=1 agent --auto 'two words'".into(),
            program: "/opt/agent".into(),
            args: vec!["--auto".into(), "two words".into()],
            env: vec![("A".into(), "1".into())],
            brief,
            model_flag: model_flag.map(Into::into),
        }
    }

    #[test]
    fn argument_brief_is_last_and_the_model_is_two_arguments_before_it() {
        let brief = "line one\nline two\n\tindented; $(x) | y";
        let made = launch(agent(AgentBrief::Argument, Some("--model")), Some("gpt-5/high[1m]"), brief);
        let made = made.unwrap();
        assert_eq!(
            made.argv,
            ["/opt/agent", "--auto", "two words", "--model", "gpt-5/high[1m]", brief]
        );
        assert_eq!(made.env, [("A".to_string(), "1".to_string())]);
        assert!(!made.manual);
        let made = launch(agent(AgentBrief::Argument, Some("--model")), None, brief).unwrap();
        assert_eq!(made.argv, ["/opt/agent", "--auto", "two words", brief]);
    }

    #[test]
    fn flag_brief_follows_its_flag() {
        let brief = AgentBrief::Flag { flag: "--prompt-interactive".into() };
        let made = launch(agent(brief, Some("-m")), Some("pro"), "do it").unwrap();
        assert_eq!(made.argv[3..], ["-m", "pro", "--prompt-interactive", "do it"]);
    }

    #[test]
    fn manual_brief_never_reaches_argv() {
        let made = launch(agent(AgentBrief::Manual, None), None, "- a list").unwrap();
        assert!(made.manual);
        assert_eq!(made.argv, ["/opt/agent", "--auto", "two words"]);
    }

    #[test]
    fn a_model_is_never_an_option_and_needs_a_model_flag() {
        let long = "a".repeat(65);
        for bad in ["", "-m", "--yolo", "a b", "a\n", "a;b", "$(x)", "é", long.as_str()] {
            assert_eq!(
                launch(agent(AgentBrief::Argument, Some("--model")), Some(bad), "do it"),
                Err(AdapterError::InvalidModel),
                "accepted {bad:?}"
            );
        }
        assert_eq!(
            launch(agent(AgentBrief::Argument, None), Some("gpt-5"), "do it"),
            Err(AdapterError::ModelUnsupported)
        );
    }

    #[test]
    fn invalid_briefs_are_rejected() {
        let too_long = "a".repeat(MAX_BRIEF_BYTES + 1);
        for bad in [
            "",
            "   \n\t",
            "-p",
            "--dangerously-skip-permissions",
            "has a nul\0byte",
            "bell\x07",
            too_long.as_str(),
        ] {
            assert_eq!(
                launch(agent(AgentBrief::Argument, None), None, bad),
                Err(AdapterError::InvalidBrief),
                "accepted {bad:?}"
            );
        }
    }

    #[test]
    fn agent_ids_are_a_shape_only() {
        for id in ["claude", "commandcode", "my-agent-2"] {
            assert!(valid_agent_id(id), "{id}");
        }
        let long = "a".repeat(65);
        for id in ["", "Claude", "2a", "-a", "a b", "/bin/sh", "a_b", long.as_str()] {
            assert!(!valid_agent_id(id), "{id}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_program_only_on_the_login_path_is_found() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("terax-login-only");
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(executable_in("terax-login-only", None), Err(AdapterError::Unavailable));
        let found = executable_in("terax-login-only", dir.path().to_str()).unwrap();
        assert_eq!(Path::new(&found), program);
        // A relative path stays refused, also where it would be found.
        assert_eq!(
            executable_in("./terax-login-only", dir.path().to_str()),
            Err(AdapterError::InvalidExecutable)
        );
        // An empty or relative entry never finds a program in the work folder.
        let here = tempfile::tempdir_in(".").unwrap();
        let name = here.path().file_name().unwrap().to_str().unwrap();
        std::fs::copy(&program, here.path().join("terax-relative")).unwrap();
        assert!(lsp::resolve_binary_in("terax-relative", Some(name)).is_some());
        for path in [name, "", ":", &format!("./{name}:")] {
            assert_eq!(
                executable_in("terax-relative", Some(path)),
                Err(AdapterError::Unavailable),
                "{path:?}"
            );
        }
    }

    #[test]
    fn executable_is_absolute_and_found() {
        let own = std::env::current_exe().unwrap();
        let own = own.to_str().unwrap();
        assert!(Path::new(&executable(own, None).unwrap()).is_absolute());
        for relative in ["./claude", "../claude", "bin/claude"] {
            assert_eq!(executable(relative, None), Err(AdapterError::InvalidExecutable), "{relative}");
        }
        assert_eq!(executable("terax-no-such-agent", None), Err(AdapterError::Unavailable));
    }
}
