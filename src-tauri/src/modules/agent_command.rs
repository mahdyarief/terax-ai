//! Whether a CLI agent's start command can be found before it is typed into a
//! terminal. Only a hint: a shell alias or function is invisible to a PATH
//! lookup on this machine, so "not found" never blocks a launch.
//!
//! Native local/WSL only. The probe extracts a plain executable name and
//! never executes arbitrary command syntax; an unknown program (variables,
//! subshells, globs, relative paths) yields `None`. A server over SSH is
//! never asked here, so a local answer is never used to claim an SSH agent
//! exists (the web policy already classifies this command `Read`).

/// The program a start command runs, or `None` when that cannot be told
/// without a shell (variables, subshells, globs, `~`, relative paths).
pub(crate) fn command_program(command: &str) -> Option<String> {
    let mut words = command.split_whitespace();
    loop {
        let word = words.next()?;
        // `FOO=1 claude`: leading variable assignments.
        if let Some(eq) = word.find('=') {
            let name = &word[..eq];
            if eq > 0 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                continue;
            }
        }
        if matches!(word, "env" | "exec" | "command") {
            continue;
        }
        let word = word.trim_matches(|c| c == '"' || c == '\'');
        if word.is_empty()
            || word.starts_with('-')
            || word.contains(|c: char| "$`()[]{};|&<>*?~!\"'".contains(c))
        {
            return None;
        }
        let has_separator = word.contains('/') || word.contains('\\');
        if has_separator && !std::path::Path::new(word).is_absolute() && !word.starts_with('/') {
            return None;
        }
        return Some(word.to_string());
    }
}

fn available_here(program: &str) -> Option<bool> {
    // Mirrors `lsp::resolve_binary`: search PATH (including the login
    // shell's PATH, e.g. ~/.local/bin) without spawning anything.
    Some(crate::modules::lsp::resolve_binary(program).is_some())
}

#[cfg(windows)]
fn available_in_wsl(distro: &str, program: &str) -> Option<bool> {
    use crate::modules::workspace::{normalize_wsl_value, wsl_exec_capture, wsl_login_shell};
    // The user's shell, interactive, so PATH from `.bashrc` (nvm, ~/.local/bin)
    // and aliases count. fish has its own syntax; plain sh is the fallback.
    let shell = wsl_login_shell(distro.to_string()).unwrap_or_else(|_| "sh".into());
    let shell = if shell.ends_with("fish") {
        "sh".to_string()
    } else {
        shell
    };
    const SCRIPT: &str = r#"if command -v -- "$1" >/dev/null 2>&1; then echo terax-found; else echo terax-missing; fi"#;
    let out = wsl_exec_capture(distro, &shell, &["-lic", SCRIPT, "terax", program]).ok()?;
    match normalize_wsl_value(out, "").as_str() {
        "terax-found" => Some(true),
        "terax-missing" => Some(false),
        _ => None,
    }
}

#[cfg(not(windows))]
fn available_in_wsl(_distro: &str, _program: &str) -> Option<bool> {
    None
}

/// `Some(found)` for this machine or a WSL distro; `None` when it cannot be
/// told. A server over SSH is never asked: its PATH is the server's.
#[tauri::command]
#[specta::specta]
pub async fn agent_command_available(
    command: String,
    distro: Option<String>,
) -> Result<Option<bool>, String> {
    let Some(program) = command_program(&command) else {
        return Ok(None);
    };
    super::fs::blocking(move || {
        Ok(match distro.as_deref() {
            Some(distro) if !distro.is_empty() => available_in_wsl(distro, &program),
            _ => available_here(&program),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_plain_programs() {
        assert_eq!(command_program("claude"), Some("claude".into()));
        assert_eq!(command_program("codex resume"), Some("codex".into()));
        assert_eq!(command_program("FOO=1 claude --x"), Some("claude".into()));
        assert_eq!(command_program("env FOO=1 pi"), Some("pi".into()));
        assert_eq!(command_program("exec grok"), Some("grok".into()));
        assert_eq!(
            command_program("/usr/local/bin/opencode"),
            Some("/usr/local/bin/opencode".into())
        );
    }

    #[test]
    fn refuses_untellable_syntax() {
        for bad in [
            "",
            "   ",
            "$AGENT",
            "$(which claude)",
            "claude; rm -rf /",
            "claude|tee",
            "~/bin/claude",
            "./claude",
            "../claude",
            "-la",
            "claude`id`",
        ] {
            assert_eq!(command_program(bad), None, "accepted {bad:?}");
        }
    }

    #[test]
    fn a_program_on_path_is_found_and_a_made_up_one_is_not() {
        // available_here goes through resolve_binary, which consults the
        // login shell's PATH (e.g. ~/.local/bin, ~/.cargo/bin) before the
        // process PATH. cargo is on that PATH; a made-up name is not.
        assert_eq!(available_here("cargo"), Some(true));
        assert_eq!(available_here("terax-no-such-agent-cli"), Some(false));
    }
}
