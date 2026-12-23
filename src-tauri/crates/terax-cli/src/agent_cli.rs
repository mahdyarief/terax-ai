use serde_json::{Map, Value};
use terax_control_protocol::public::agents;

const FLAGS: &[(&str, &str)] = &[
    ("--tab", "name"),
    ("--request-id", "requestId"),
    ("--brief", "brief"),
    ("--provider", "provider"),
    ("--model", "model"),
    ("--artifact", "artifact"),
    ("--id", "id"),
    ("--revision", "revision"),
    ("--message", "message"),
    ("--title", "title"),
    ("--state", "state"),
    ("--task", "task"),
    ("--note", "note"),
    ("--status", "status"),
    (NEW_WORKER, "newWorker"),
];
/// The only flag without a value.
const NEW_WORKER: &str = "--new-worker";

pub(super) fn parse(args: &[String]) -> Result<(String, Value), String> {
    let (op, rest) = match args {
        [group, sub, rest @ ..] => (op(group, sub)?, rest),
        _ => return Err("usage: missing agent command".to_string()),
    };
    if op == "agent_wait" {
        return wait_args(rest).map(|params| (op.to_string(), params));
    }
    let mut params = Map::new();
    let mut index = 0;
    while index < rest.len() {
        let flag = rest[index].as_str();
        let Some(&(_, key)) = FLAGS.iter().find(|(known, _)| *known == flag) else {
            return Err(format!("unknown option: {flag}"));
        };
        if params.contains_key(key) {
            return Err(format!("duplicate option: {flag}"));
        }
        if flag == NEW_WORKER {
            params.insert(key.to_string(), Value::Bool(true));
            index += 1;
            continue;
        }
        let Some(value) = rest.get(index + 1) else {
            return Err(format!("option requires a value: {flag}"));
        };
        index += 2;
        if key == "revision" {
            let revision = value
                .parse::<u32>()
                .map_err(|_| "invalid_params: revision must be a u32".to_string())?;
            params.insert(key.to_string(), Value::from(revision));
        } else if key == "task" {
            let task = value
                .parse::<u32>()
                .map_err(|_| "invalid_params: task must be a u32".to_string())?;
            params.insert(key.to_string(), Value::from(task));
        } else {
            params.insert(key.to_string(), Value::String(value.clone()));
        }
    }
    let validated = agents::validate(op, Value::Object(params))?;
    Ok((op.to_string(), validated))
}

pub(crate) fn known(group: &str, sub: &str) -> bool {
    op(group, sub).is_ok()
}

fn op(group: &str, sub: &str) -> Result<&'static str, String> {
    match (group, sub) {
        ("agent", "list") => Ok("agent_list"),
        ("agent", "status") => Ok("agent_status"),
        ("agent", "spawn") => Ok("agent_spawn"),
        ("agent", "assign") => Ok("agent_assign"),
        ("agent", "stop") => Ok("agent_stop"),
        ("agent", "wait") => Ok("agent_wait"),
        ("task", "create") => Ok("task_create"),
        ("task", "update") => Ok("task_update"),
        ("task", "list") => Ok("task_list"),
        ("task", "send") => Ok("task_send"),
        ("task", "artifact") => Ok("task_artifact"),
        ("task", "inbox") => Ok("task_inbox"),
        ("task", "report") => Ok("task_report"),
        ("task", "complete") => Ok("task_complete"),
        _ => Err(format!("unknown command: {group} {sub}")),
    }
}

fn wait_args(rest: &[String]) -> Result<Value, String> {
    let mut params = Map::new();
    let mut index = 0;
    while index < rest.len() {
        let flag = rest[index].as_str();
        if !matches!(flag, "--since" | "--seconds") {
            return Err(format!("unknown option: {flag}"));
        }
        let value = rest
            .get(index + 1)
            .ok_or_else(|| format!("option requires a value: {flag}"))?;
        index += 2;
        match flag {
            "--since" => {
                if params.contains_key("since") {
                    return Err("duplicate option: --since".into());
                }
                params.insert("since".into(), Value::String(value.clone()));
            }
            "--seconds" => {
                if params.contains_key("seconds") {
                    return Err("duplicate option: --seconds".into());
                }
                let seconds = value
                    .parse::<u64>()
                    .ok()
                    .filter(|n| (1..=600).contains(n))
                    .ok_or_else(|| "invalid_params: seconds must be from 1 to 600".to_string())?;
                params.insert("seconds".into(), Value::from(seconds));
            }
            _ => return Err(format!("unknown option: {flag}")),
        }
    }
    if !params.contains_key("seconds") {
        params.insert("seconds".into(), Value::from(50));
    }
    Ok(Value::Object(params))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(args: &[&str]) -> Result<(String, Value), String> {
        parse(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn maps_commands_and_flags() {
        let cases: &[(&[&str], &str, Value)] = &[
            (&["agent", "list"], "agent_list", json!({})),
            (
                &["agent", "status", "--tab", "work"],
                "agent_status",
                json!({"name": "work"}),
            ),
            (
                &[
                    "agent",
                    "spawn",
                    "--tab",
                    "w",
                    "--provider",
                    "claude",
                    "--brief",
                    "b",
                    "--request-id",
                    "q",
                ],
                "agent_spawn",
                json!({"name": "w", "provider": "claude", "brief": "b", "requestId": "q"}),
            ),
            (
                &[
                    "agent",
                    "assign",
                    "--tab",
                    "w",
                    "--brief",
                    "b",
                    "--request-id",
                    "q",
                ],
                "agent_assign",
                json!({"name": "w", "brief": "b","requestId":"q"}),
            ),
            (
                &[
                    "agent",
                    "spawn",
                    "--new-worker",
                    "--tab",
                    "w",
                    "--brief",
                    "b",
                    "--request-id",
                    "q",
                ],
                "agent_spawn",
                json!({"name": "w", "brief": "b", "requestId": "q", "newWorker": true}),
            ),
            (
                &["agent", "stop", "--tab", "w", "--request-id", "q"],
                "agent_stop",
                json!({"name": "w", "requestId": "q"}),
            ),
            (
                &[
                    "task",
                    "create",
                    "--tab",
                    "w",
                    "--brief",
                    "b",
                    "--request-id",
                    "q",
                ],
                "task_create",
                json!({"name": "w", "brief": "b", "requestId": "q"}),
            ),
            (
                &[
                    "task",
                    "create",
                    "--title",
                    "Fix CSV import",
                    "--note",
                    "Check the parser",
                    "--request-id",
                    "q",
                ],
                "task_create",
                json!({"title": "Fix CSV import", "note": "Check the parser", "requestId": "q"}),
            ),
            (
                &[
                    "task",
                    "update",
                    "--task",
                    "3",
                    "--revision",
                    "5",
                    "--status",
                    "waiting",
                    "--note",
                    "Waiting for review",
                ],
                "task_update",
                json!({"task": 3, "revision": 5, "status": "waiting", "note": "Waiting for review"}),
            ),
            (&["task", "list"], "task_list", json!({})),
            (
                &[
                    "agent",
                    "spawn",
                    "--tab",
                    "w",
                    "--provider",
                    "claude",
                    "--brief",
                    "b",
                    "--task",
                    "3",
                    "--request-id",
                    "q",
                ],
                "agent_spawn",
                json!({"name": "w", "provider": "claude", "brief": "b", "task": 3, "requestId": "q"}),
            ),
            (
                &["task", "report", "--message", "ok", "--state", "done"],
                "task_report",
                json!({"message": "ok", "state": "done"}),
            ),
            (
                &["task", "report", "--message", "ok"],
                "task_report",
                json!({"message": "ok"}),
            ),
            (
                &["task", "report", "--message", "ok", "--artifact", r"C:\ws\a b.md"],
                "task_report",
                json!({"message": "ok", "artifact": r"C:\ws\a b.md"}),
            ),
            (
                &["task", "report", "--message", "ok", "--artifact", "/ws/a.md"],
                "task_report",
                json!({"message": "ok", "artifact": "/ws/a.md"}),
            ),
            (
                &["task", "report", "--message", "ok", "--artifact", "out/a b.md"],
                "task_report",
                json!({"message": "ok", "artifact": "out/a b.md"}),
            ),
            (
                &["task", "complete", "--tab", "w", "--revision", "3"],
                "task_complete",
                json!({"name": "w", "revision": 3}),
            ),
            (
                &["agent", "spawn", "--tab", "w", "--title", "Fix", "--provider", "claude",
                  "--brief", "b", "--request-id", "q"],
                "agent_spawn",
                json!({"name": "w", "title": "Fix", "provider": "claude", "brief": "b", "requestId": "q"}),
            ),
            (
                &["task", "create", "--tab", "w", "--title", "Fix", "--brief", "b", "--request-id", "q"],
                "task_create",
                json!({"name": "w", "title": "Fix", "brief": "b", "requestId": "q"}),
            ),
            (
                &["task", "report", "--message", "ok", "--state", "question"],
                "task_report",
                json!({"message": "ok", "state": "question"}),
            ),
            (
                &["agent", "wait"],
                "agent_wait",
                json!({"seconds": 50}),
            ),
            (
                &["agent", "wait", "--since", "abc", "--seconds", "5"],
                "agent_wait",
                json!({"since": "abc", "seconds": 5}),
            ),
        ];
        for (args, op, params) in cases {
            assert_eq!(
                run(args).unwrap(),
                (op.to_string(), params.clone()),
                "{args:?}"
            );
        }
    }

    #[test]
    fn rejects_bad_input_and_duplicates() {
        let invalid: &[&[&str]] = &[
            &[],
            &["agent"],
            &["agent", "bogus"],
            &["ship", "list"],
            &["agent", "list", "--tab", "w"],
            &["agent", "list", "extra"],
            &["agent", "status", "--tab", "w", "--tab", "x"],
            &["agent", "status", "--tab"],
            &["agent", "status", "--name", "w"],
            &["agent", "status", "--tab", "w", "--brief", "b"],
            &["agent", "status"],
            &["agent", "spawn", "--tab", "w", "--brief", "b"],
            &["agent", "spawn", "--tab", "w", "--role", "r", "--brief", "b", "--request-id", "q"],
            &["role", "list"],
            &["skill", "list"],
            &["skill", "read", "--id", "s"],
            &[
                "agent",
                "spawn",
                "--tab",
                "w",
                "--provider",
                "claude",
                "--model",
                "-opus",
                "--brief",
                "b",
                "--request-id",
                "q",
            ],
            &[
                "agent", "spawn", "--tab", "w", "--provider", "claude", "--brief", "b",
            ],
            &["task", "report", "--message", "x", "--message", "y"],
            &["task", "complete", "--tab", "w"],
            &["task", "complete", "--tab", "w", "--revision", "-1"],
            &["task", "complete", "--tab", "w", "--revision", "nope"],
            &["task", "complete", "--tab", "w", "--revision", "4294967296"],
            &["task", "report", "--message", "bad\rline"],
            &["task", "report", "--message", "x", "--state", "finished"],
            &["task", "create", "--title", "t", "--request-id", "q", "--tab", "w"],
            &["task", "create", "--title", "t", "--note", "n", "--brief", "b", "--request-id", "q"],
            &["task", "create", "--note", "n", "--request-id", "q"],
            &["task", "update", "--task", "3", "--revision", "5"],
            &["task", "update", "--task", "3", "--status", "waiting"],
            &["task", "update", "--task", "0", "--revision", "5", "--status", "waiting"],
            &["task", "update", "--task", "x", "--revision", "5", "--status", "waiting"],
            &["task", "update", "--task", "3", "--revision", "5", "--status", "Done"],
            &["task", "update", "--task", "3", "--revision", "5", "--note", "a\nb"],
            &["task", "list", "--tab", "w"],
            &["agent", "spawn", "--tab", "w", "--title", "", "--provider", "claude", "--brief", "b", "--request-id", "q"],
            &["agent", "spawn", "--tab", "w", "--provider", "claude", "--brief", "b", "--request-id", "q", "--title", "a\nb"],
            &["agent", "wait", "--seconds", "0"],
            &["agent", "wait", "--seconds", "601"],
            &["agent", "wait", "--seconds", "nope"],
            &["agent", "wait", "--since"],
            &["agent", "wait", "--bogus"],
            &["agent", "wait", "--since", "a", "--since", "b"],
        ];
        for args in invalid {
            assert!(run(args).is_err(), "{args:?}");
        }
    }
}
