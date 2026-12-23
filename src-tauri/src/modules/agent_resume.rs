//! The command that reopens an agent's conversation after Terax restarted.
//!
//! A hook reports the agent's session id for its pane; a fresh shell in that
//! pane then types the resume command once, so the conversation comes back
//! instead of a bare prompt. Pure: no shell is spawned here — nothing in this
//! module launches a process, including in tests.
//!
//! Leaf identity is kept separate from shell identity: the session id stored
//! on a leaf (`session:{agent,sessionId}`) is this module's input, never the
//! PTY/shell `session_id`. The caller binds an authenticated hook update to
//! the live pane/instance, validates, and only then asks I's sole writer to
//! record it; resume fires once, after a confirmed fresh owner spawn with a
//! validated prior session — never on renderer rebuild, attach, replay,
//! duplicate hooks, or a stale session.

use std::path::Path;

use terax_control_protocol::hook::AgentName;
use terax_state::settings::AgentBrief;

use crate::modules::agent_command::ResolvedAgent;

/// Longest session id accepted. Every supported agent uses a UUID or a short
/// prefixed id; anything longer is not one of theirs.
const MAX_SESSION_ID: usize = 256;

/// A session id is typed into the shell, so it is restricted to characters no
/// shell has to quote: letters, digits, `.`, `_`, `:` and `-`. This shape
/// also makes option injection impossible (a leading `-` is allowed by the
/// char set but never reaches a flag position: the id is always the final
/// argv element after the agent's own flag, and `resume_argv` rejects ids
/// that start with `-`).
pub fn valid_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= MAX_SESSION_ID
        && !session_id.starts_with('-')
        && session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

/// The argv that resumes `session_id` for `agent`.
///
/// Every agent here can resume by id; `None` means either the agent has no
/// resume command Terax knows, or the id is not one it may type.
pub fn resume_argv(agent: AgentName, session_id: &str) -> Option<Vec<String>> {
    if !valid_session_id(session_id) {
        return None;
    }
    // Flags checked against each CLI's own help or docs on 2026-12-10.
    let argv: Vec<&str> = match agent {
        AgentName::Claude => vec!["claude", "--resume"],
        AgentName::Codex => vec!["codex", "resume"],
        AgentName::Gemini => vec!["gemini", "--resume"],
        AgentName::Pi => vec!["pi", "--session"],
        AgentName::OpenCode => vec!["opencode", "--session"],
        AgentName::Grok => vec!["grok", "--resume"],
    };
    let mut argv: Vec<String> = argv.into_iter().map(str::to_string).collect();
    argv.push(session_id.to_string());
    Some(argv)
}

/// The arguments that make a worker continue `session_id`: the owner's own
/// arguments stay, and the model and first prompt may follow.
///
/// Only claude and codex: `claude --resume <id> [prompt]` and
/// `codex resume <id> [prompt]`, both with `--model`, checked against `--help`
/// of claude 2.1.355 and codex 0.179.0 on 2026-12-22. `None` starts a new
/// conversation: a wrapper program, or an argument not listed here, could be a
/// subcommand, choose another session or swallow the id.
pub fn continue_args(id: &str, agent: &ResolvedAgent, session_id: &str) -> Option<Vec<String>> {
    let name = AgentName::parse(id)?;
    // Options without a value, then options with exactly one.
    let (flags, valued) = match name {
        AgentName::Claude => (
            "--allow-dangerously-skip-permissions --chrome --dangerously-skip-permissions \
             --disable-slash-commands --ide --no-chrome --strict-mcp-config --verbose",
            "--agent --append-system-prompt --effort --fallback-model --model --permission-mode \
             --plugin-dir --setting-sources --settings",
        ),
        AgentName::Codex => (
            "--approve-for-me --dangerously-bypass-approvals-and-sandbox --no-alt-screen --oss \
             --search --strict-config --yolo",
            "-a --ask-for-approval -c --config --disable --enable -m --model -p --profile -s --sandbox",
        ),
        _ => return None,
    };
    let listed = |list: &str, word: &str| list.split(' ').any(|option| option == word);
    let mut words = agent.args.iter().map(String::as_str);
    while let Some(word) = words.next() {
        let inline = word.split_once('=').is_some_and(|(flag, _)| listed(valued, flag));
        let known = inline
            || listed(flags, word)
            || listed(valued, word) && words.next().is_some_and(|value| !value.starts_with('-'));
        if !known {
            return None;
        }
    }
    let program = Path::new(&agent.program).file_stem()?.to_str()?;
    let mut resume = resume_argv(name, session_id)?.into_iter();
    if resume.next()? != program || agent.brief != AgentBrief::Argument {
        return None;
    }
    let mut args = agent.args.clone();
    // `resume` is a codex subcommand and `--resume` a claude option.
    let at = if name == AgentName::Codex { 0 } else { args.len() };
    args.insert(at, resume.next()?);
    args.extend(resume);
    Some(args)
}

/// `resume_argv` as the one line typed into a restored shell. Ids are already
/// restricted to characters no shell expands, so joining with spaces is safe.
/// Resume line for a stored leaf ref (`{agent, sessionId}`): parses the
/// agent name and validates the id. Unknown agents or invalid ids resume
/// nothing (the pane opens a plain shell).
pub fn resume_line_for(reference: &terax_state::workspace::AgentSessionRef) -> Option<String> {
    let agent = AgentName::parse(&reference.agent)?;
    resume_line(agent, &reference.session_id)
}

pub fn resume_line(agent: AgentName, session_id: &str) -> Option<String> {
    Some(resume_argv(agent, session_id)?.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_agents_get_their_own_resume_argv() {
        let id = "0b98c1a4-7e0e-4f7b-9d1f-2b6d6f2a5c11";
        for (agent, expected) in [
            (AgentName::Claude, vec!["claude", "--resume", id]),
            (AgentName::Codex, vec!["codex", "resume", id]),
            (AgentName::Gemini, vec!["gemini", "--resume", id]),
            (AgentName::Pi, vec!["pi", "--session", id]),
            (AgentName::OpenCode, vec!["opencode", "--session", id]),
            (AgentName::Grok, vec!["grok", "--resume", id]),
        ] {
            assert_eq!(
                resume_argv(agent, id),
                Some(expected.iter().map(|s| s.to_string()).collect())
            );
        }
    }

    #[test]
    fn invalid_ids_never_resume() {
        for bad in [
            "", "-x", "--help", "a b", "a;b", "a|b", "a$(id)", "a`id`", "a'b", "a\"b", "a~b", "é",
        ] {
            assert!(!valid_session_id(bad), "accepted {bad:?}");
            assert_eq!(resume_argv(AgentName::Claude, bad), None);
        }
        let too_long = "a".repeat(257);
        assert!(!valid_session_id(&too_long));
        assert_eq!(resume_argv(AgentName::Claude, &too_long), None);
        let at_max = "a".repeat(256);
        assert!(valid_session_id(&at_max));
        assert!(valid_session_id("sess_1.2:3-4"));
    }

    fn agent(program: &str, args: &[&str]) -> ResolvedAgent {
        ResolvedAgent {
            command: String::new(),
            program: program.into(),
            args: args.iter().map(|a| a.to_string()).collect(),
            env: vec![],
            brief: AgentBrief::Argument,
            model_flag: Some("--model".into()),
        }
    }

    #[test]
    fn a_worker_continues_with_the_owner_arguments_model_and_prompt() {
        let argv = |id: &str, program: &str, args: &[&str]| {
            let mut agent = agent(program, args);
            agent.args = continue_args(id, &agent, "s-1").unwrap();
            crate::modules::agent_adapters::launch(agent, Some("m"), "next task", &[])
                .unwrap()
                .argv
        };
        assert_eq!(
            argv("claude", "/opt/claude", &["--permission-mode", "plan", "--effort=high"]),
            ["/opt/claude", "--permission-mode", "plan", "--effort=high", "--resume", "s-1",
                "--model", "m", "next task"]
        );
        assert_eq!(
            argv("codex", "codex", &["--yolo", "-c", "a=b"]),
            ["codex", "resume", "--yolo", "-c", "a=b", "s-1", "--model", "m", "next task"]
        );
    }

    #[test]
    fn a_worker_starts_anew_when_resuming_is_not_verified() {
        for (id, program, args) in [
            ("claude", "npx", &["claude"][..]),
            ("claude", "my-claude", &[]),
            ("claude", "claude", &["--continue"]),
            ("claude", "claude", &["--resume=other"]),
            ("claude", "claude", &["--session-id", "x"]),
            ("claude", "claude", &["--add-dir", "/a"]),
            ("claude", "claude", &["--model"]),
            ("claude", "claude", &["--model", "--continue"]),
            ("codex", "codex", &["exec"]),
            ("codex", "codex", &["resume", "--last"]),
            ("codex", "claude", &[]),
            ("opencode", "opencode", &[]),
            ("grok", "grok", &[]),
            ("antigravity", "agy", &[]),
            ("freebuff", "freebuff", &[]),
            ("mine", "claude", &[]),
        ] {
            assert_eq!(continue_args(id, &agent(program, args), "s-1"), None, "{program} {args:?}");
        }
        assert_eq!(continue_args("claude", &agent("claude", &[]), "--last"), None);
        let manual = ResolvedAgent { brief: AgentBrief::Manual { auto: false }, ..agent("claude", &[]) };
        assert_eq!(continue_args("claude", &manual, "s-1"), None);
    }

    #[test]
    fn resume_line_for_ref_parses_agent_and_id() {
        let ok = terax_state::workspace::AgentSessionRef {
            agent: "codex".into(),
            session_id: "abc-123".into(),
        };
        assert_eq!(resume_line_for(&ok).as_deref(), Some("codex resume abc-123"));
        let bad_agent = terax_state::workspace::AgentSessionRef {
            agent: "shell".into(),
            session_id: "abc-123".into(),
        };
        assert_eq!(resume_line_for(&bad_agent), None);
        let bad_id = terax_state::workspace::AgentSessionRef {
            agent: "claude".into(),
            session_id: "--resume".into(),
        };
        assert_eq!(resume_line_for(&bad_id), None);
    }

    #[test]
    fn resume_line_matches_argv() {
        assert_eq!(
            resume_line(AgentName::Codex, "abc-123"),
            Some("codex resume abc-123".to_string())
        );
        assert_eq!(resume_line(AgentName::Codex, "-abc"), None);
    }
}

#[cfg(test)]
mod extra_tests {
    use super::*;
    use terax_state::workspace::AgentSessionRef;

    #[test]
    fn session_ref_round_trips_through_resume_line() {
        let r = AgentSessionRef { agent: "claude".into(), session_id: "abc-123".into() };
        assert_eq!(resume_line_for(&r).as_deref(), Some("claude --resume abc-123"));
    }
}
