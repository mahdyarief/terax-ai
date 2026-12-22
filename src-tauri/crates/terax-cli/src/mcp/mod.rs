use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;

use serde_json::{json, Value};
mod agents;
use terax_control_protocol::public::{agents::AGENT_OPS, validate, OPS};
use terax_sdk::{Client, Error};

const MAX_LINE: usize = 65536;
const PROTOCOL_VERSION: &str = "2025-06-18";

pub(super) fn run() -> io::Result<()> {
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = io::stdout().lock();
    serve(&mut Live::default(), &mut reader, &mut writer)
}

trait Backend {
    fn operations(&mut self) -> Result<Vec<String>, Error>;
    fn call(&mut self, op: &str, args: Value) -> Result<Value, Error>;
}

#[derive(Default)]
struct Live(Option<Client>);

impl Live {
    fn client(&mut self) -> Result<&mut Client, Error> {
        if self.0.is_none() {
            self.0 = Some(Client::connect()?);
        }
        Ok(self.0.as_mut().expect("client was just connected"))
    }
}

impl<B: Backend + ?Sized> Backend for &mut B {
    fn operations(&mut self) -> Result<Vec<String>, Error> {
        (**self).operations()
    }

    fn call(&mut self, op: &str, args: Value) -> Result<Value, Error> {
        (**self).call(op, args)
    }
}

impl Backend for Live {
    fn operations(&mut self) -> Result<Vec<String>, Error> {
        // An MCP process can outlive a takeover or an OFF/ON transition.
        self.0 = Some(Client::connect()?);
        Ok(self.client()?.operations().to_vec())
    }

    fn call(&mut self, op: &str, args: Value) -> Result<Value, Error> {
        self.client()?.call(op, args)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    New,
    Initializing,
    Ready,
}

struct Server<B> {
    backend: B,
    state: State,
}

fn serve<B: Backend>(
    backend: &mut B,
    reader: &mut impl BufRead,
    writer: &mut impl Write,
) -> io::Result<()> {
    let mut server = Server {
        backend,
        state: State::New,
    };
    loop {
        let line = match read_frame(reader)? {
            Frame::Eof => return Ok(()),
            Frame::Oversized => {
                write_message(
                    writer,
                    &error_response(&Value::Null, -32600, "line exceeds 65536 bytes"),
                )?;
                continue;
            }
            Frame::Line(line) => line,
        };
        if let Some(response) = handle_line(&mut server, &line) {
            write_message(writer, &response)?;
        }
    }
}

fn write_message(writer: &mut impl Write, message: &Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(message).map_err(io::Error::other)?;
    bytes.push(b'\n');
    if bytes.len() > MAX_LINE {
        let error = json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":-32603,"message":"response too large"}});
        bytes = serde_json::to_vec(&error).map_err(io::Error::other)?;
        bytes.push(b'\n');
        if bytes.len() > MAX_LINE {
            return Err(io::Error::other("response too large"));
        }
    }
    writer.write_all(&bytes)?;
    writer.flush()
}

enum Frame {
    Eof,
    Oversized,
    Line(Vec<u8>),
}

fn read_frame(reader: &mut impl BufRead) -> io::Result<Frame> {
    let mut line = Vec::new();
    let mut saw_bytes = false;
    let mut oversized = false;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            if !saw_bytes {
                return Ok(Frame::Eof);
            }
            return Ok(if oversized {
                Frame::Oversized
            } else {
                Frame::Line(line)
            });
        }
        saw_bytes = true;
        let (take, newline) = match buf.iter().position(|&byte| byte == b'\n') {
            Some(index) => (index + 1, true),
            None => (buf.len(), false),
        };
        if !oversized {
            if take > MAX_LINE - line.len() {
                oversized = true;
                line.clear();
            } else {
                line.extend_from_slice(&buf[..take]);
            }
        }
        reader.consume(take);
        if newline {
            if oversized {
                return Ok(Frame::Oversized);
            }
            line.pop();
            return Ok(Frame::Line(line));
        }
    }
}

fn handle_line<B: Backend>(server: &mut Server<B>, line: &[u8]) -> Option<Value> {
    let Ok(message) = serde_json::from_slice::<Value>(line) else {
        return Some(error_response(&Value::Null, -32700, "Parse error"));
    };
    let Some(object) = message.as_object() else {
        return Some(error_response(&Value::Null, -32600, "Invalid Request"));
    };
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(error_response(&Value::Null, -32600, "Invalid Request"));
    }
    let id = object.get("id").cloned();
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        return id.map(|id| error_response(&id, -32600, "Invalid Request"));
    };
    let params = object.get("params").cloned().unwrap_or(Value::Null);
    let Some(id) = id else {
        if method == "notifications/initialized" && server.state == State::Initializing {
            server.state = State::Ready;
        }
        return None;
    };
    Some(match request(server, method, params) {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => error_response(&id, code, message),
    })
}

fn request<B: Backend>(
    server: &mut Server<B>,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    match method {
        "initialize" => {
            if server.state != State::New {
                return Err((-32600, "already initialized".to_string()));
            }
            if !params.is_object() {
                return Err((-32602, "initialize requires an object".to_string()));
            }
            server.state = State::Initializing;
            Ok(json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "terax", "version": env!("CARGO_PKG_VERSION") },
            }))
        }
        _ if server.state != State::Ready => Err((-32002, "Server not initialized".to_string())),
        "ping" => Ok(json!({})),
        "tools/list" => {
            let ops = server
                .backend
                .operations()
                .map_err(|error| (-32603, format!("{}: {}", error.code, error.message)))?;
            let tools: Vec<Value> = OPS
                .iter()
                .filter(|op| ops.iter().any(|available| available.as_str() == **op))
                .map(|op| {
                    json!({
                        "name": op,
                        "description": description(op),
                        "inputSchema": schema(op),
                    })
                })
                .chain(
                    AGENT_OPS
                        .iter()
                        .filter(|op| ops.iter().any(|v| v == **op))
                        .filter_map(|op| agents::tool(op)),
                )
                .collect();
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => tools_call(server, params),
        _ => Err((-32601, format!("Method not found: {method}"))),
    }
}

fn tools_call<B: Backend>(server: &mut Server<B>, params: Value) -> Result<Value, (i64, String)> {
    let Some(object) = params.as_object() else {
        return Err((
            -32602,
            "invalid_params: params must be an object".to_string(),
        ));
    };
    let Some(name) = object.get("name").and_then(Value::as_str) else {
        return Err((-32602, "invalid_params: name must be a string".to_string()));
    };
    let args = match object.get("arguments") {
        None | Some(Value::Null) => json!({}),
        Some(value) if value.is_object() => value.clone(),
        Some(_) => {
            return Err((
                -32602,
                "invalid_params: arguments must be an object".to_string(),
            ))
        }
    };
    if !OPS.contains(&name) && !AGENT_OPS.contains(&name) {
        return Err((-32602, format!("unsupported: {name}")));
    }
    let ops = server
        .backend
        .operations()
        .map_err(|error| (-32603, format!("{}: {}", error.code, error.message)))?;
    if !ops.iter().any(|available| available.as_str() == name) {
        return Err((-32602, format!("unsupported: {name}")));
    }
    let mut args = validate(name, args).map_err(|error| (-32602, error))?;
    if let Some(path) = args.get("path").and_then(Value::as_str) {
        if Path::new(path).is_relative() {
            let absolute = std::path::absolute(path).map_err(|error| {
                (
                    -32602,
                    format!("invalid_params: cannot resolve path: {error}"),
                )
            })?;
            let Some(text) = absolute.to_str() else {
                return Err((
                    -32602,
                    "invalid_params: path is not valid UTF-8".to_string(),
                ));
            };
            args["path"] = json!(text);
        }
    }
    Ok(match server.backend.call(name, args) {
        Ok(result) => json!({
            "content": [{ "type": "text", "text": result.to_string() }],
            "isError": false,
        }),
        Err(error) => json!({
            "content": [{ "type": "text", "text": format!("{}: {}", error.code, error.message) }],
            "isError": true,
        }),
    })
}

fn error_response(id: &Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() },
    })
}

fn description(op: &str) -> &'static str {
    match op {
        "get_context" => "Inspect the active Terax tab and workspace context.",
        "get_selection" => "Ask the user to share the active editor selection once.",
        "list_terminals" => "List non-private terminal tabs in this workspace without screen contents.",
        "notify" => "Show a brief status in the current workspace.",
        "manage_layout" => "Split existing tabs, resize, focus or restore the terminal layout without closing sessions.",
        "show_diff" => "Show a working-tree or staged Git diff without editing the repository.",
        "open_file" => "Open a file in the Terax editor.",
        "show_preview" => "Show a file preview in the Terax editor.",
        "get_diagnostics" => "Read editor diagnostics for a file, optionally paginated.",
        _ => "",
    }
}

fn schema(op: &str) -> Value {
    match op {
        "notify" => json!({"type":"object","properties":{"message":{"type":"string","maxLength":256}},"required":["message"],"additionalProperties":false}),
        "manage_layout"=>json!({"type":"object","properties":{"action":{"enum":["focus","split","resize","restore"]},"tabId":{"type":"integer","minimum":1},"percent":{"type":"integer","minimum":20,"maximum":80}},"required":["action"],"additionalProperties":false}),
        "get_context" | "get_selection" | "list_terminals" => json!({
            "type": "object",
            "properties": {},
            "additionalProperties": false,
        }),
        "show_diff" => json!({"type":"object","properties":{"path":{"type":"string"},"staged":{"type":"boolean"},"focus":{"type":"boolean"}},"additionalProperties":false,"required":["path"]}),
        "open_file" => json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "line": { "type": "integer", "minimum": 1 },
                "column": { "type": "integer", "minimum": 1 },
                "focus": { "type": "boolean" },
            },
            "required": ["path"],
            "additionalProperties": false,
        }),
        "show_preview" => json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "mode": { "type": "string", "enum": ["preview", "split"] },
                "beside": { "type": "boolean" },
                "focus": { "type": "boolean" },
            },
            "required": ["path"],
            "additionalProperties": false,
        }),
        "get_diagnostics" => json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "offset": { "type": "integer", "minimum": 0 },
                "revision": { "type": "integer", "minimum": 0 },
            },
            "required": ["path"],
            "additionalProperties": false,
        }),
        _ => json!({ "type": "object" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct Fake {
        ops: Vec<String>,
        calls: Vec<(String, Value)>,
        error: Option<Error>,
    }

    impl Fake {
        fn new(ops: &[&str]) -> Self {
            Self {
                ops: ops.iter().map(|op| op.to_string()).collect(),
                calls: Vec::new(),
                error: None,
            }
        }

        fn handle(&mut self, state: State, line: &str) -> Option<Value> {
            let mut server = Server {
                backend: &mut *self,
                state,
            };
            handle_line(&mut server, line.as_bytes())
        }
    }

    impl Backend for Fake {
        fn operations(&mut self) -> Result<Vec<String>, Error> {
            Ok(self.ops.clone())
        }

        fn call(&mut self, op: &str, args: Value) -> Result<Value, Error> {
            self.calls.push((op.to_string(), args));
            if let Some(error) = &self.error {
                return Err(error.clone());
            }
            Ok(json!({ "op": op }))
        }
    }

    fn exchange(mut backend: Fake, input: impl AsRef<[u8]>) -> (Vec<Value>, Fake) {
        let mut reader = Cursor::new(input.as_ref().to_vec());
        let mut output = Vec::new();
        serve(&mut backend, &mut reader, &mut output).expect("serve");
        let text = String::from_utf8(output).expect("utf8 output");
        assert!(text.is_empty() || text.ends_with('\n'));
        let responses = text
            .lines()
            .map(|line| serde_json::from_str(line).expect("response is JSON"))
            .collect();
        (responses, backend)
    }

    fn request(id: u64, method: &str, params: Value) -> String {
        format!(
            "{}\n",
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        )
    }

    fn init() -> String {
        format!(
            "{}{}",
            request(
                1,
                "initialize",
                json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}})
            ),
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n"
        )
    }

    #[test]
    fn handshake_strict_states_and_ping() {
        let input = format!(
            "{}{}{}{}{}{}{}{}",
            request(1, "ping", json!({})),
            request(2, "tools/list", json!({})),
            request(3, "initialize", json!({"protocolVersion":"2025-06-18"})),
            request(4, "tools/list", json!({})),
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            request(5, "initialize", json!({})),
            request(6, "ping", json!({})),
            request(7, "unknown/method", json!({})),
        );
        let (responses, _) = exchange(Fake::new(&["get_context"]), input);
        assert_eq!(responses.len(), 7);

        assert_eq!(responses[0]["id"], 1);
        assert_eq!(responses[0]["error"]["code"], -32002);
        assert_eq!(responses[1]["id"], 2);
        assert_eq!(responses[1]["error"]["code"], -32002);

        let init = &responses[2]["result"];
        assert_eq!(responses[2]["id"], 3);
        assert_eq!(init["protocolVersion"], "2025-06-18");
        assert_eq!(init["capabilities"]["tools"]["listChanged"], false);
        assert_eq!(init["serverInfo"]["name"], "terax");

        assert_eq!(responses[3]["id"], 4);
        assert_eq!(responses[3]["error"]["code"], -32002);
        assert_eq!(responses[4]["id"], 5);
        assert_eq!(responses[4]["error"]["code"], -32600);
        assert_eq!(responses[5]["id"], 6);
        assert_eq!(responses[5]["result"], json!({}));
        assert_eq!(responses[6]["id"], 7);
        assert_eq!(responses[6]["error"]["code"], -32601);
    }

    #[test]
    fn valid_handshake_lists_only_advertised_tools_and_calls_them() {
        let input = format!(
            "{}{}{}",
            init(),
            request(2, "tools/list", json!({})),
            request(
                3,
                "tools/call",
                json!({"name":"open_file","arguments":{"path":"src/lib.rs","line":3}})
            )
        );
        let (responses, _) = exchange(Fake::new(&["open_file", "get_context"]), input);
        assert_eq!(responses.len(), 3);
        let tools = responses[1]["result"]["tools"].as_array().expect("tools");
        let names: Vec<&str> = tools
            .iter()
            .map(|tool| tool["name"].as_str().expect("name"))
            .collect();
        assert_eq!(names, vec!["get_context", "open_file"]);
        assert_eq!(tools[1]["inputSchema"]["required"], json!(["path"]));

        let call = &responses[2]["result"];
        assert_eq!(call["isError"], false);
        assert_eq!(call["content"][0]["type"], "text");
        assert_eq!(call["content"][0]["text"], "{\"op\":\"open_file\"}");
    }

    #[test]
    fn call_normalizes_args_resolves_relative_paths_and_records_backend_input() {
        let input = format!(
            "{}{}{}",
            init(),
            request(
                2,
                "tools/call",
                json!({"name":"open_file","arguments":{"path":"src/lib.rs","line":9}})
            ),
            request(3, "tools/call", json!({"name":"get_context"}))
        );
        let (responses, backend) = exchange(Fake::new(&["open_file", "get_context"]), input);
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[1]["id"], 2);
        assert_eq!(responses[1]["result"]["isError"], false);
        assert_eq!(responses[2]["id"], 3);
        assert_eq!(responses[2]["result"]["isError"], false);
        assert_eq!(backend.calls.len(), 2);
        let (op, args) = &backend.calls[0];
        assert_eq!(op.as_str(), "open_file");
        let path = args["path"].as_str().expect("path");
        assert!(Path::new(path).is_absolute());
        assert!(path.ends_with("src/lib.rs"));
        assert_eq!(args["line"], 9);
        assert_eq!(args["focus"], false);
        assert!(args.get("column").is_none());
        assert_eq!(backend.calls[1], ("get_context".to_string(), json!({})));
    }

    #[test]
    fn rejects_private_unknown_and_invalid_tool_calls() {
        let mut backend = Fake::new(&["get_context"]);
        let cases = [
            (
                json!({"name":"run_command","arguments":{}}),
                -32602,
                "unsupported: run_command",
            ),
            (
                json!({"name":"open_file","arguments":{"path":"a"}}),
                -32602,
                "unsupported: open_file",
            ),
            (
                json!({"name":"get_context","arguments":{"token":"secret"}}),
                -32602,
                "invalid_params: unexpected field: token",
            ),
            (
                json!({"name":"get_context","arguments":[]}),
                -32602,
                "invalid_params: arguments must be an object",
            ),
            (
                json!({"arguments":{}}),
                -32602,
                "invalid_params: name must be a string",
            ),
        ];
        for (params, code, message) in cases {
            let line = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params": params});
            let response = backend
                .handle(State::Ready, &line.to_string())
                .expect("response");
            assert_eq!(response["error"]["code"], code, "{params}");
            assert_eq!(response["error"]["message"], message, "{params}");
        }
        assert!(backend.calls.is_empty());
    }

    #[test]
    fn operation_failure_is_an_is_error_tool_result() {
        let mut backend = Fake::new(&["get_context"]);
        backend.error = Some(Error {
            code: "unauthorized".to_string(),
            message: "invalid credential".to_string(),
        });
        let line =
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_context"}});
        let response = backend
            .handle(State::Ready, &line.to_string())
            .expect("response");
        assert_eq!(response["result"]["isError"], true);
        assert_eq!(
            response["result"]["content"][0]["text"],
            "unauthorized: invalid credential"
        );
    }

    #[test]
    fn lines_are_bounded_at_65536_bytes_including_newline_and_eof_exits() {
        let classify = |input: Vec<u8>| match read_frame(&mut Cursor::new(input)).expect("frame") {
            Frame::Eof => "eof",
            Frame::Oversized => "too_large",
            Frame::Line(line) => {
                assert!(!line.contains(&b'\n'));
                "line"
            }
        };
        assert_eq!(classify(Vec::new()), "eof");
        assert_eq!(classify(vec![b'x'; MAX_LINE - 1]), "line");
        assert_eq!(classify(vec![b'x'; MAX_LINE]), "line");
        let mut full = vec![b'x'; MAX_LINE - 1];
        full.push(b'\n');
        assert_eq!(classify(full), "line");
        let mut over = vec![b'x'; MAX_LINE];
        over.push(b'\n');
        assert_eq!(classify(over), "too_large");

        let input = format!(
            "{}{}\n{}",
            init(),
            "x".repeat(MAX_LINE),
            request(9, "tools/call", json!({"name":"get_context"}))
        );
        let (responses, backend) = exchange(Fake::new(&["get_context"]), input);
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[1]["error"]["code"], -32600);
        assert_eq!(responses[1]["error"]["message"], "line exceeds 65536 bytes");
        assert_eq!(responses[2]["result"]["isError"], false);
        assert_eq!(backend.calls.len(), 1);

        // A request padded to exactly 65536 bytes including LF is accepted.
        let base = request(1, "ping", json!({}));
        let padded = format!("{}{}", " ".repeat(MAX_LINE - base.len()), base);
        assert_eq!(padded.len(), MAX_LINE);
        assert_eq!(padded.as_bytes().last(), Some(&b'\n'));
        let (responses, _) = exchange(Fake::new(&[]), init() + &padded);
        assert_eq!(responses.len(), 2);
        assert_eq!(responses[1]["result"], json!({}));
    }

    #[test]
    fn documents_cover_every_tool_and_the_fixture_matches_validation() {
        let guide = include_str!("../../../../../docs/control-api/v1/mcp.md");
        let calls: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../docs/control-api/v1/fixtures/calls.json"
        ))
        .unwrap();
        for op in OPS.iter().chain(AGENT_OPS) {
            let row = format!("| `{op}` |");
            assert!(guide.contains(&row), "mcp.md has no row for {op}");
            assert!(calls.iter().any(|c| c["op"] == *op), "no fixture for {op}");
        }
        for call in calls {
            let got = validate(call["op"].as_str().unwrap(), call["args"].clone());
            match call["error"].as_str() {
                Some(code) => assert_eq!(got.unwrap_err().split(':').next(), Some(code), "{call}"),
                None => assert_eq!(got.unwrap(), call["normalized"], "{call}"),
            }
        }
    }

    #[test]
    fn parse_and_invalid_request_errors_keep_stdout_protocol_only() {
        let input = b"not json\n[]\n{\"jsonrpc\":\"1.0\",\"id\":1,\"method\":\"ping\"}\n";
        let (responses, _) = exchange(Fake::new(&[]), input);
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[0]["error"]["code"], -32700);
        assert_eq!(responses[0]["id"], Value::Null);
        assert_eq!(responses[1]["error"]["code"], -32600);
        assert_eq!(responses[2]["error"]["code"], -32600);

        // A final line without LF is still handled, and EOF exits cleanly.
        let last = "{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"ping\"}";
        let (responses, _) = exchange(Fake::new(&[]), last);
        assert_eq!(responses.len(), 1);
        assert_eq!(responses[0]["id"], 8);
        assert_eq!(responses[0]["error"]["code"], -32002);
    }
}
