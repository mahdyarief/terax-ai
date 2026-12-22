//! Open a file in the Terax editor from your own program. In a Terax terminal:
//! `cargo run -p terax-sdk --example open_file -- src/main.rs 12`

use serde_json::{json, Value};
use terax_sdk::{Client, Error};

fn open_file(path: &str, line: u32) -> Result<Value, Error> {
    // Reads TERAX_CONTROL_ADDR, TERAX_CONTROL_TOKEN and TERAX_PANE_ID.
    let client = Client::connect()?;
    client.call("open_file", json!({ "path": path, "line": line }))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let file = args.next().ok_or("usage: open_file <file> [line]")?;
    let line = args.next().map_or(Ok(1), |n| n.parse())?;
    // The host accepts only absolute paths inside the terminal's Space.
    let path = std::path::absolute(file)?;
    let result = open_file(path.to_str().ok_or("path is not UTF-8")?, line)?;
    println!("opened in tab {}", result["tabId"]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};

    #[test]
    fn opens_a_file_on_a_fixture_host() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        std::env::set_var("TERAX_CONTROL_ADDR", listener.local_addr().unwrap().to_string());
        std::env::set_var("TERAX_CONTROL_TOKEN", "fixture");
        std::env::set_var("TERAX_PANE_ID", "7");
        let host = std::thread::spawn(move || {
            let results = [json!({ "public_ops": ["open_file"] }), json!({ "tabId": 9 })];
            results.map(|result| {
                let (mut stream, _) = listener.accept().unwrap();
                let mut line = String::new();
                BufReader::new(&stream).read_line(&mut line).unwrap();
                let request: Value = serde_json::from_str(&line).unwrap();
                let answer = json!({ "protocol": 1, "id": request["id"], "ok": true, "result": result });
                writeln!(stream, "{answer}").unwrap();
                request
            })
        });
        assert_eq!(open_file("/work/a.rs", 12).unwrap()["tabId"], 9);
        let [hello, call] = host.join().unwrap();
        assert_eq!(hello["method"], "capabilities");
        assert_eq!(call["caller"]["pane_id"], 7);
        let args = json!({ "path": "/work/a.rs", "line": 12 });
        assert_eq!(call["params"], json!({ "op": "open_file", "args": args }));
    }
}
