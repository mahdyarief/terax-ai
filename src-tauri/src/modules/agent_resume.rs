//! The command that reopens an agent's conversation after Terax restarted.
//!
//! A hook reports the agent's session id for its pane; a fresh shell in that
//! pane then types the resume command once, so the conversation comes back
//! instead of a bare prompt. Pure: no shell is spawned here.

use terax_control_protocol::hook::AgentName;

/// Longest session id accepted. Every supported agent uses a UUID or a short
/// prefixed id; anything longer is not one of theirs.
const MAX_SESSION_ID: usize = 256;

/// A session id is typed into the shell, so it is restricted to characters no
/// shell has to quote: letters, digits, `.`, `_`, `:` and `-`.
pub fn valid_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= MAX_SESSION_ID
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

/// `resume_argv` as the one line typed into a restored shell. Ids are already
/// restricted to characters no shell expands, so joining with spaces is safe.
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
            assert_eq!(resume_argv(agent, id), Some(expected.iter().map(|s| s.to_string()).collect()), "{agent:?}");
        }
    }

    #[test]
    fn a_session_id_a_shell_would_have_to_quote_is_refused() {
        for bad in [
            "",
            "id with space",
            "id'; rm -rf ~",
            "id\nclaude",
            "$(whoami)",
            "id\"",
            "id|cat",
            "id>file",
            "id&",
            "id~",
            "id*",
        ] {
            assert_eq!(resume_argv(AgentName::Claude, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_session_id_is_bounded() {
        let longest = "a".repeat(MAX_SESSION_ID);
        assert!(resume_argv(AgentName::Claude, &longest).is_some());
        let too_long = "a".repeat(MAX_SESSION_ID + 1);
        assert_eq!(resume_argv(AgentName::Claude, &too_long), None);
    }

    #[test]
    fn every_agent_the_hook_protocol_names_can_resume() {
        for agent in [
            AgentName::Claude,
            AgentName::Codex,
            AgentName::Gemini,
            AgentName::Pi,
            AgentName::OpenCode,
            AgentName::Grok,
        ] {
            assert!(
                resume_line(agent, "abc123").is_some(),
                "{agent:?} has no resume command"
            );
        }
    }

    #[test]
    fn the_line_is_the_argv_joined_for_the_shell() {
        assert_eq!(
            resume_line(AgentName::Codex, "019b0f4e").as_deref(),
            Some("codex resume 019b0f4e")
        );
    }
}
