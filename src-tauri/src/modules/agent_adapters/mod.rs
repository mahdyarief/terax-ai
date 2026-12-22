//! Stage 0 provider adapters for the two CLIs verified against local help.
//!
//! Pure argv construction: nothing here spawns a process and no step goes
//! through a shell. A brief is passed as one argv element at spawn; there is
//! no terminal key injection.

use std::fmt;
use std::path::{Component, Path};
#[cfg(test)]
use std::process::Command;

// Windows caps a process command line at 32767 UTF-16 units, so keep the
// single brief argument well below that on its own.
const MAX_BRIEF_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentProvider {
    Claude,
    Codex,
}

impl AgentProvider {
    pub fn parse(value: &str) -> Result<Self, AdapterError> {
        match value {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            _ => Err(AdapterError::UnknownProvider),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdapterError {
    UnknownProvider,
    InvalidBrief,
    InvalidExecutable,
    InvalidModel,
}

impl fmt::Display for AdapterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownProvider => f.write_str("unknown provider"),
            Self::InvalidBrief => f.write_str("invalid brief"),
            Self::InvalidExecutable => f.write_str("invalid executable"),
            Self::InvalidModel => f.write_str("invalid_params"),
        }
    }
}

impl std::error::Error for AdapterError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedProfile {
    provider: AgentProvider,
    executable: String,
}

impl TrustedProfile {
    pub fn new(provider: &str, executable: &str) -> Result<Self, AdapterError> {
        let provider = AgentProvider::parse(provider)?;
        validate_executable(provider, executable)?;
        Ok(Self {
            provider,
            executable: executable.to_owned(),
        })
    }

    pub fn provider(&self) -> AgentProvider {
        self.provider
    }

    pub fn executable(&self) -> &str {
        &self.executable
    }
}

/// The model is its own argument, so it can never change the brief or add a flag.
pub fn interactive_argv(
    profile: &TrustedProfile,
    model: Option<&str>,
    brief: &str,
) -> Result<Vec<String>, AdapterError> {
    validate_brief(brief)?;
    let mut argv = vec![profile.executable.clone()];
    if let Some(model) = model {
        if !valid_model(model) {
            return Err(AdapterError::InvalidModel);
        }
        argv.extend(["--model".to_string(), model.to_string()]);
    }
    argv.push(brief.to_string());
    Ok(argv)
}

/// A leading dash would reach the agent CLI as an option.
pub fn valid_model(model: &str) -> bool {
    (1..=64).contains(&model.len())
        && !model.starts_with('-')
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:/[]-".contains(&b))
}

#[cfg(test)]
pub fn interactive_command(profile: &TrustedProfile, brief: &str) -> Result<Command, AdapterError> {
    let argv = interactive_argv(profile, None, brief)?;
    let mut command = Command::new(&argv[0]);
    command.arg(&argv[1]);
    Ok(command)
}

fn validate_brief(brief: &str) -> Result<(), AdapterError> {
    // shortcut: a leading '-' is rejected instead of using a '--' separator,
    // check both CLIs accept '--' before relaxing this.
    let invalid = brief.trim().is_empty()
        || brief.len() > MAX_BRIEF_BYTES
        || brief.starts_with('-')
        || brief
            .chars()
            .any(|c| c == '\0' || (c.is_control() && !matches!(c, '\n' | '\r' | '\t')));
    if invalid {
        return Err(AdapterError::InvalidBrief);
    }
    Ok(())
}

/// Only the host may resolve an executable. Never take this path from a task.
fn validate_executable(provider: AgentProvider, executable: &str) -> Result<(), AdapterError> {
    let path = Path::new(executable);
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(AdapterError::InvalidExecutable)?;
    let stem = if cfg!(windows) {
        name.strip_suffix(".exe").unwrap_or(name)
    } else {
        name
    };
    if stem != provider.as_str()
        || executable.chars().any(char::is_control)
        || (executable != name && !path.is_absolute())
        || path.components().any(|c| c == Component::ParentDir)
    {
        return Err(AdapterError::InvalidExecutable);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_interactive_argv_passes_brief_as_one_argument() {
        let profile = TrustedProfile::new("claude", "claude").unwrap();
        assert_eq!(profile.provider(), AgentProvider::Claude);
        assert_eq!(profile.provider().as_str(), "claude");
        assert_eq!(profile.executable(), "claude");
        let brief = "line one\nline two\n\tindented";
        assert_eq!(
            interactive_argv(&profile, None, brief),
            Ok(vec![
                "claude".to_string(),
                "line one\nline two\n\tindented".to_string(),
            ])
        );
    }

    #[test]
    fn codex_interactive_argv_passes_brief_as_one_argument() {
        let profile = TrustedProfile::new("codex", "codex").unwrap();
        assert_eq!(profile.provider(), AgentProvider::Codex);
        let brief = "first line\nsecond line\r\nthird line";
        assert_eq!(
            interactive_argv(&profile, None, brief),
            Ok(vec!["codex".to_string(), brief.to_string()])
        );
    }

    #[test]
    fn multiline_brief_is_one_arg_in_a_shell_free_command() {
        let executable = if cfg!(windows) {
            r"C:\Program Files\Claude\claude.exe"
        } else {
            "/opt/bin/claude"
        };
        let profile = TrustedProfile::new("claude", executable).unwrap();
        let brief = "brief line 1\nbrief line 2\n\nlast line";
        let command = interactive_command(&profile, brief).unwrap();
        assert_eq!(command.get_program().to_string_lossy(), executable);
        let args = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(args, vec![brief.to_string()]);
        assert!(!matches!(
            command.get_program().to_str(),
            Some("sh" | "bash" | "zsh" | "cmd" | "powershell")
        ));
    }

    #[test]
    fn model_is_two_arguments_before_the_brief_and_never_an_option() {
        let profile = TrustedProfile::new("codex", "codex").unwrap();
        assert_eq!(
            interactive_argv(&profile, Some("gpt-5.2/high[1m]"), "do it").unwrap(),
            ["codex", "--model", "gpt-5.2/high[1m]", "do it"]
        );
        let long = "a".repeat(65);
        for bad in ["", "-m", "--yolo", "a b", "a\n", "a;b", "$(x)", "é", long.as_str()] {
            assert_eq!(
                interactive_argv(&profile, Some(bad), "do it"),
                Err(AdapterError::InvalidModel),
                "accepted {bad:?}"
            );
        }
    }

    #[test]
    fn unknown_providers_are_rejected() {
        assert_eq!(
            AgentProvider::parse("gemini"),
            Err(AdapterError::UnknownProvider)
        );
        assert_eq!(
            TrustedProfile::new("claude-code", "claude"),
            Err(AdapterError::UnknownProvider)
        );
    }

    #[test]
    fn invalid_briefs_are_rejected() {
        let profile = TrustedProfile::new("codex", "codex").unwrap();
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
                interactive_argv(&profile, None, bad),
                Err(AdapterError::InvalidBrief),
                "accepted {bad:?}"
            );
            assert!(
                interactive_command(&profile, bad).is_err(),
                "command accepted {bad:?}"
            );
        }
    }

    #[test]
    fn invalid_or_untrusted_executables_are_rejected() {
        for bad in [
            "",
            " claude",
            "claude --flag",
            "sh -c",
            "$(which claude)",
            "claude;rm -rf /",
            "claude|tee",
            "./claude",
            "../claude",
            "-claude",
            ".claude",
            "/usr/bin/../bin/claude",
            "codex",
            "sh",
            "/bin/sh",
            "claude.cmd",
            "claude.bat",
        ] {
            assert_eq!(
                TrustedProfile::new("claude", bad),
                Err(AdapterError::InvalidExecutable),
                "accepted {bad:?}"
            );
        }
        #[cfg(unix)]
        assert!(TrustedProfile::new("claude", "/usr/local/bin/claude").is_ok());
        assert!(TrustedProfile::new("codex", "codex").is_ok());
    }
}
