use serde_json::{json, Value};
use terax_control_protocol::public::agents::AGENT_OPS;

fn text(max: usize) -> Value {
    json!({ "type": "string", "minLength": 1, "maxLength": max })
}

fn revision() -> Value {
    json!({ "type": "integer", "minimum": 0, "maximum": 4294967295u32 })
}

pub(super) fn tool(op: &str) -> Option<Value> {
    if !AGENT_OPS.contains(&op) {
        return None;
    }
    let (description, properties, required) = match op {
        "agent_list" => (
            "List the named workers in this workspace.",
            json!({}),
            json!([]),
        ),
        "agent_status" => (
            "Read one named worker's current status.",
            json!({ "name": text(64) }),
            json!(["name"]),
        ),
        "agent_spawn" => (
            "Start a named worker from a role with its initial brief.",
            json!({
                "name": text(64),
                "role": text(128),
                "brief": text(8192),
                "requestId": text(128),
            }),
            json!(["name", "role", "brief", "requestId"]),
        ),
        "agent_assign" => (
            "Assign a new brief to an existing named worker.",
            json!({
                "name": text(64),
                "brief": text(8192),
                "requestId": text(128),
            }),
            json!(["name", "brief", "requestId"]),
        ),
        "agent_stop" => (
            "Stop a named worker.",
            json!({ "name": text(64), "requestId": text(128) }),
            json!(["name", "requestId"]),
        ),
        "task_create" => (
            "Create a task for a named worker.",
            json!({
                "name": text(64),
                "brief": text(8192),
                "requestId": text(128),
            }),
            json!(["name", "brief", "requestId"]),
        ),
        "task_inbox" => (
            "Read messages addressed to your own run.",
            json!({}),
            json!([]),
        ),
        "task_send" => (
            "Send a message to a worker by run ID without writing to its PTY.",
            json!({"id":text(128),"requestId":text(128),"message":text(2048)}),
            json!(["id", "requestId", "message"]),
        ),
        "task_artifact" => (
            "Reference a workspace-relative result file in a message to a worker by run ID.",
            json!({"id":text(128),"requestId":text(128),"message":text(2048),"artifact":text(1024)}),
            json!(["id", "requestId", "message", "artifact"]),
        ),
        "task_report" => (
            "Record a progress report message.",
            json!({ "message": text(2048) }),
            json!(["message"]),
        ),
        "task_complete" => (
            "Mark a named worker's task complete at its current revision.",
            json!({ "name": text(64), "revision": revision() }),
            json!(["name", "revision"]),
        ),
        "skill_list" => (
            "List the skills available in this workspace.",
            json!({}),
            json!([]),
        ),
        "skill_read" => (
            "Read one skill by id.",
            json!({ "id": text(128) }),
            json!(["id"]),
        ),
        "role_list" => (
            "List the roles available in this workspace.",
            json!({}),
            json!([]),
        ),
        _ => unreachable!("AGENT_OPS covers every handled operation"),
    };
    Some(json!({
        "name": op,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": false,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use terax_control_protocol::public::agents::validate;

    const FIELDS: [(&str, &[&str]); 14] = [
        ("agent_list", &[]),
        ("agent_status", &["name"]),
        ("agent_spawn", &["name", "role", "brief", "requestId"]),
        ("agent_assign", &["name", "brief", "requestId"]),
        ("agent_stop", &["name", "requestId"]),
        ("task_create", &["name", "brief", "requestId"]),
        ("task_inbox", &[]),
        ("task_send", &["id", "requestId", "message"]),
        ("task_artifact", &["id", "requestId", "message", "artifact"]),
        ("task_report", &["message"]),
        ("task_complete", &["name", "revision"]),
        ("skill_list", &[]),
        ("skill_read", &["id"]),
        ("role_list", &[]),
    ];

    fn max_len(field: &str) -> Option<usize> {
        match field {
            "name" => Some(64),
            "role" | "id" | "requestId" => Some(128),
            "artifact" => Some(1024),
            "brief" => Some(8192),
            "message" => Some(2048),
            _ => None,
        }
    }

    fn sample(fields: &[&str]) -> Value {
        let mut object = serde_json::Map::new();
        for field in fields {
            let value = if *field == "revision" {
                json!(0)
            } else {
                json!("x")
            };
            object.insert((*field).to_string(), value);
        }
        Value::Object(object)
    }

    #[test]
    fn only_agent_ops_have_tool_schemas() {
        assert_eq!(FIELDS.len(), AGENT_OPS.len());
        for op in ["run_command", "get_context", "open_file", "", "AGENT_OPS"] {
            assert!(tool(op).is_none(), "{op}");
        }
    }

    #[test]
    fn every_schema_matches_validation_fields_and_bounds() {
        for (op, fields) in FIELDS {
            assert!(AGENT_OPS.contains(&op), "{op}");
            let schema = tool(op).unwrap_or_else(|| panic!("{op}: missing tool"));
            assert_eq!(schema["name"], op);
            assert!(
                schema["description"]
                    .as_str()
                    .is_some_and(|d| !d.is_empty()),
                "{op}"
            );
            let input = &schema["inputSchema"];
            assert_eq!(input["type"], "object", "{op}");
            assert_eq!(input["additionalProperties"], false, "{op}");
            assert_eq!(input["required"], json!(fields), "{op}");
            let properties = input["properties"].as_object().expect("properties");
            assert_eq!(properties.len(), fields.len(), "{op}");
            for field in fields {
                let property = properties
                    .get(*field)
                    .unwrap_or_else(|| panic!("{op}: {field}"));
                if *field == "revision" {
                    assert_eq!(property, &revision(), "{op}");
                } else {
                    let max = max_len(field).unwrap_or_else(|| panic!("{op}: unknown {field}"));
                    assert_eq!(property, &text(max), "{op}: {field}");
                }
            }
        }
    }

    #[test]
    fn schema_required_fields_are_accepted_and_each_one_is_required() {
        for (op, fields) in FIELDS {
            let args = sample(fields);
            assert_eq!(validate(op, args.clone()).unwrap(), args, "{op}");
            for missing in fields {
                let mut object = args.as_object().unwrap().clone();
                object.remove(*missing);
                let error = validate(op, Value::Object(object)).unwrap_err();
                assert!(error.starts_with("invalid_params:"), "{op}: {error}");
            }
        }
    }
}
