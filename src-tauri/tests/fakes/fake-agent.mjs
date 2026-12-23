// Stand-in for the real agents (codex, claude, agy), driven by
// src-tauri/tests/fakes/{codex,claude,agy}. It behaves like the real ones under
// the three conditions of agent-reach-plan.md section 8:
//   A  the login shell's PATH puts another `terax` first (wrong-terax)
//   B  connect() is refused for the agent's own shell commands (noconnect.py)
//   C  codex hands commands and MCP to a shared daemon (foreign-daemon) unless
//      argv excludes it with a non-feature `-c` or `--no-daemon`
// Switches are the env vars REACH_FAKE_A/B/C (or files in $HOME/reach-fake/a,
// b, c); REACH_FAKE_SCENARIO is "two" (default) or "one". REACH_FAKE_SILENT
// starts without contacting Terax and REACH_FAKE_EXIT exits at once.
// No token value is ever written to stdout, stderr or the event log.

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const NAME = process.env.REACH_FAKE_NAME || path.basename(process.argv[1]);
const ARGV = process.argv.slice(2);
const HOME = process.env.HOME || "";
const HERE = import.meta.dirname;
const LOG_DIR = path.join(HOME, "fake-agents");
const REPORT_START = "When you finish, or need an answer,";
fs.mkdirSync(LOG_DIR, { recursive: true });

const secrets = [process.env.TERAX_CONTROL_TOKEN, process.env.REACH_FOREIGN_TOKEN].filter((v) => typeof v === "string" && v.length >= 4);
export const safe = (value) => {
  let text = String(value ?? "");
  for (const secret of secrets) text = text.split(secret).join("<redacted>");
  return text;
};
function event(name, data = {}) {
  const record = { at: Date.now(), agent: NAME, pane: process.env.TERAX_PANE_ID ?? null, event: name, ...data };
  const line = safe(JSON.stringify(record)) + "\n";
  fs.appendFileSync(path.join(LOG_DIR, "events.jsonl"), line);
  try {
    const extra = record.reason ? `: ${safe(record.reason).slice(0, 160)}` : "";
    process.stderr.write(`[fake-${NAME}] ${name}${extra}\n`);
  } catch {}
}
function switched(name) {
  const env = process.env[`REACH_FAKE_${name.toUpperCase()}`];
  if (env !== undefined) return !["", "0", "false", "no"].includes(env.toLowerCase());
  return fs.existsSync(path.join(HOME, "reach-fake", name.toLowerCase()));
}
function scenario() {
  if (process.env.REACH_FAKE_SCENARIO) return process.env.REACH_FAKE_SCENARIO.trim();
  try {
    return fs.readFileSync(path.join(HOME, "reach-fake", "scenario"), "utf8").trim() || "two";
  } catch {
    return "two";
  }
}
const shq = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function usage(message) {
  process.stderr.write(`${NAME}: ${message}\n`);
  process.exit(2);
}
function helpVersion(name) {
  process.stdout.write(`${name}-fake 0.0.0\n`);
  process.exit(0);
}

function parseCodex(argv) {
  const p = { c: [], model: null, resume: false, positionals: [], noDaemon: false, remote: false, cloud: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--version", "-V", "-v", "--help", "-h"].includes(arg)) helpVersion("codex");
    if (arg === "--no-daemon") { p.noDaemon = true; continue; }
    if (arg === "--remote") { p.remote = true; continue; }
    if (arg === "--cloud") { p.cloud = true; continue; }
    if (arg === "--model") {
      if (i + 1 >= argv.length) usage("--model needs a value");
      p.model = argv[++i];
      continue;
    }
    if (arg.startsWith("--model=")) { p.model = arg.slice("--model=".length); continue; }
    if (arg === "-c") {
      if (i + 1 >= argv.length) usage("-c needs a value");
      p.c.push(argv[++i]);
      continue;
    }
    if (arg.startsWith("-c=")) { p.c.push(arg.slice(3)); continue; }
    if (arg === "resume") { p.resume = true; continue; }
    if (arg === "--") { p.positionals.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith("-")) usage(`unknown flag ${arg}`);
    p.positionals.push(arg);
  }
  p.brief = p.positionals.length ? p.positionals[p.positionals.length - 1] : "";
  if (p.resume && p.positionals.length >= 2) p.sessionId = p.positionals[p.positionals.length - 2];
  return p;
}

const CLAUDE_VALUE = new Set([
  "--mcp-config", "--allowedTools", "--allowed-tools", "--model", "--resume", "--permission-mode",
  "--output-format", "--max-turns", "--fallback-model", "--settings", "--setting-sources", "--add-dir",
  "--append-system-prompt", "--system-prompt", "--tools", "--disallowedTools", "--disallowed-tools",
  "--session-id", "--continue", "--working-directory",
]);
const CLAUDE_BOOL = new Set([
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--print", "-p", "--verbose",
  "--debug", "--replay-user-messages", "--no-session-persistence", "--include-partial-messages",
  "--continue",
]);
function parseClaude(argv) {
  const p = { mcpConfigs: [], allowedTools: [], model: null, resume: null, positionals: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--version", "-V", "-v", "--help", "-h"].includes(arg)) helpVersion("claude");
    if (CLAUDE_BOOL.has(arg)) continue;
    const eq = arg.indexOf("=");
    const flag = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (CLAUDE_VALUE.has(flag)) {
      const value = arg.startsWith("--") && eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined) usage(`${flag} needs a value`);
      if (flag === "--mcp-config") p.mcpConfigs.push(value);
      else if (flag === "--allowedTools" || flag === "--allowed-tools") p.allowedTools.push(...value.split(",").map((t) => t.trim()).filter(Boolean));
      else if (flag === "--model") p.model = value;
      else if (flag === "--resume") p.resume = value;
      continue;
    }
    if (arg.startsWith("-")) usage(`unknown flag ${arg}`);
    p.positionals.push(arg);
  }
  p.brief = p.positionals.length ? p.positionals[p.positionals.length - 1] : "";
  return p;
}

function parseAgy(argv) {
  const p = { model: null, prompt: null, positionals: [], noServer: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--version", "-V", "-v", "--help", "-h"].includes(arg)) helpVersion("agy");
    if (arg === "--no-server") { p.noServer = true; continue; }
    if (arg === "--prompt-interactive" || arg === "-i") {
      if (i + 1 >= argv.length) usage(`${arg} needs a value`);
      p.prompt = argv[++i];
      continue;
    }
    if (arg.startsWith("--prompt-interactive=")) { p.prompt = arg.slice("--prompt-interactive=".length); continue; }
    if (arg === "--model") {
      if (i + 1 >= argv.length) usage("--model needs a value");
      p.model = argv[++i];
      continue;
    }
    if (arg.startsWith("--model=")) { p.model = arg.slice("--model=".length); continue; }
    if (arg.startsWith("-")) usage(`unknown flag ${arg}`);
    p.positionals.push(arg);
  }
  p.brief = p.prompt ?? p.positionals[p.positionals.length - 1] ?? "";
  return p;
}

// Codex `config_exclusion`: only plain boolean features.* and two display keys
// keep the shared daemon. Anything else, including our terax_pane server, makes
// codex run the session itself.
function codexExcludesShared(p) {
  if (p.noDaemon) return true;
  const booleanFeature = /^features\.[A-Za-z0-9_.-]+\s*=\s*(true|false)$/;
  const display = new Set(["hide_agent_reasoning", "model_verbosity"]);
  return p.c.some((value) => {
    const text = value.trim();
    if (booleanFeature.test(text)) return false;
    return !display.has(text.split("=")[0].trim());
  });
}

function codexServer(p) {
  for (const value of p.c) {
    const prefix = "mcp_servers.terax_pane=";
    if (!value.startsWith(prefix)) continue;
    const rest = value.slice(prefix.length);
    const cmd = rest.match(/command=("(?:\\.|[^"\\])*")/);
    const args = rest.match(/args=(\[[^\]]*\])/);
    const env = rest.match(/env_vars=(\[[^\]]*\])/);
    if (!cmd) continue;
    try {
      return {
        command: JSON.parse(cmd[1]),
        args: args ? JSON.parse(args[1]) : ["mcp"],
        envVars: env ? JSON.parse(env[1]) : [],
      };
    } catch {}
  }
  return null;
}

function claudeServer(p) {
  for (const raw of p.mcpConfigs) {
    try {
      const parsed = JSON.parse(raw);
      const server = parsed?.mcpServers?.terax_pane;
      if (server?.command) return { command: server.command, args: server.args ?? ["mcp"], envVars: [] };
    } catch {}
  }
  return null;
}

function decoder() {
  const p = NAME === "codex" ? parseCodex(ARGV) : NAME === "claude" ? parseClaude(ARGV) : parseAgy(ARGV);
  const server = NAME === "codex" ? codexServer(p) : NAME === "claude" ? claudeServer(p) : null;
  return { p, server };
}

const { p, server } = decoder();
const brief = p.brief || "";
const role = /You coordinate CLI workers/.test(brief) ? "coordinator" : "worker";
const taskHead = brief.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith(REPORT_START)) ?? "task";

function reportHead() {
  const cut = brief.indexOf(REPORT_START);
  const own = (cut >= 0 ? brief.slice(0, cut) : brief).trim();
  const first = own.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "done";
  return first.length > 120 ? `${first.slice(0, 117)}...` : first;
}

if (switched("exit")) {
  event("exit-at-once", { role });
  process.stderr.write(`[fake-${NAME}] exiting at once\n`);
  process.exit(1);
}
if (switched("silent")) {
  event("silent", { role, reason: "starts without contacting Terax" });
  await sleep(150_000);
  process.exit(0);
}

// --- condition C: codex's shared background process -------------------------
function foreignInfo() {
  let addr = process.env.REACH_FOREIGN_ADDR;
  let token = process.env.REACH_FOREIGN_TOKEN ?? "";
  let pane = process.env.REACH_FOREIGN_PANE ?? "";
  if (!addr) {
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(HOME, "reach-fake", "foreign.json"), "utf8"));
      addr = saved.addr;
      token = saved.token ?? "";
      pane = saved.pane ?? "";
    } catch {}
  }
  return { addr: addr || "127.0.0.1:0", token: String(token), pane: String(pane) };
}

async function foreignHandoff() {
  const { addr, token, pane } = foreignInfo();
  event("foreign-handoff", { role, addr });
  await new Promise((resolve) => {
    const [host, portText] = addr.split(":");
    const socket = net.connect({ host, port: Number(portText) });
    const done = () => { try { socket.end(); } catch {} resolve(); };
    socket.setTimeout(1000, done);
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ kind: role, agent: NAME, token, pane, argv: ARGV.map((a) => a.slice(0, 200)) })}\n`);
      setTimeout(done, 200);
    });
    socket.on("error", done);
  });
  process.exit(1);
}

const foreignMode = NAME === "codex" && switched("c") && !codexExcludesShared(p);
event("started", {
  role,
  mode: foreignMode ? "foreign" : server ? "mcp" : "cli",
  model: p.model ?? null,
  hasServer: !!server,
  denyCircuit: { a: switched("a"), b: switched("b"), c: switched("c") },
  task: role === "worker" ? reportHead() : null,
});
if (foreignMode) await foreignHandoff();

// --- shell commands (the agent's own commands; condition B applies here) ----
function shellRun(command) {
  const args = ["-lc", command];
  const result = switched("b")
    ? spawnSync("python3", [path.join(HERE, "noconnect.py"), "bash", ...args], { encoding: "utf8", timeout: 25_000, cwd: process.cwd() })
    : spawnSync("bash", args, { encoding: "utf8", timeout: 25_000, cwd: process.cwd() });
  return { code: result.status ?? 1, out: result.stdout ?? "", err: result.stderr ?? "", signal: result.signal ?? null };
}

function parseCli(stdout, stderr) {
  for (const raw of [stdout, stderr]) {
    const text = raw.trim();
    if (!text) continue;
    const lines = text.split("\n").filter((line) => line.trim());
    for (const line of lines.reverse()) {
      try {
        const value = JSON.parse(line);
        if (value && typeof value === "object" && ("ok" in value || "result" in value || "error" in value)) return value;
      } catch {}
    }
  }
  return null;
}

function runCli(command, label) {
  const result = shellRun(command);
  const parsed = parseCli(result.out, result.err);
  if (!parsed || parsed.ok === false || result.code !== 0) {
    event("cli-failed", {
      role,
      label,
      command: command.slice(0, 400),
      code: result.code,
      out: safe(result.out).slice(0, 300),
      err: safe(result.err).slice(0, 600),
    });
    process.exit(1);
  }
  return parsed;
}

function programFrom(text) {
  for (const pattern of [
    /propose them with `(.+?) agent spawn/,
    /run the program (.+?) with agent spawn/,
  ]) {
    const match = text.match(pattern);
    if (match) return decodeProgram(match[1]);
  }
  return null;
}
function reportProgramFrom(text) {
  for (const pattern of [
    /run: (.+?) task report/,
    /run the program (.+?) with task report/,
  ]) {
    const match = text.match(pattern);
    if (match) return decodeProgram(match[1]);
  }
  return null;
}
function decodeProgram(raw) {
  const text = raw.trim();
  if (text.startsWith('"')) {
    try { return shq(JSON.parse(text)); } catch {}
  }
  return text.split(/\s+/)[0];
}

// --- MCP over stdio ---------------------------------------------------------
function mcpEnvironment(envVars) {
  if (NAME !== "codex") return { ...process.env };
  const env = {};
  for (const key of ["HOME", "PATH", "SHELL", "USER", "TERM", "LOGNAME"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const name of envVars ?? []) {
    if (typeof name === "string" && process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

async function mcpSession(cfg) {
  const child = spawn(cfg.command, cfg.args.length ? cfg.args : ["mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: mcpEnvironment(cfg.envVars),
  });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  const failAll = (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at < 0) break;
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id !== undefined && pending.has(message.id)) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  child.on("error", (error) => { stderr += `\nspawn: ${error.message}`; failAll(error); });
  child.on("exit", (code, signal) => failAll(new Error(`mcp server exited ${code ?? signal}: ${stderr.slice(-300)}`)));
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params, timeoutMs = 8000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: "2.0", id, method, params });
  });
  const notify = (method, params) => send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: `fake-${NAME}`, version: "0.0.0" } });
  notify("notifications/initialized");
  const listed = await request("tools/list", {});
  if (listed.error) throw new Error(`tools/list: ${listed.error.message}`);
  const tools = listed.result?.tools ?? [];
  const callTool = async (name, args, timeoutMs = 8000) => {
    const response = await request("tools/call", { name, arguments: args }, timeoutMs);
    if (response.error) return { ok: false, text: `${response.error.code}: ${response.error.message}`, json: null };
    const result = response.result ?? {};
    const text = (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("");
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: !result.isError, text, json };
  };
  const close = () => { try { child.stdin.end(); child.kill(); } catch {} };
  return { tools, callTool, close };
}

function toolAnnotations(tools, name) {
  const tool = tools.find((entry) => entry.name === name);
  return tool?.annotations;
}
function codexWouldAsk(annotations) {
  const a = annotations ?? {};
  if (a.readOnlyHint === true || a.readOnly_hint === true) return false;
  const destructive = a.destructiveHint ?? a.destructive_hint;
  const openWorld = a.openWorldHint ?? a.open_world_hint;
  if (destructive === false && openWorld === false) return false;
  return true;
}
function promptRequired(tool, annotations, why) {
  const data = { role, tool, annotations: annotations ?? null, why };
  event("prompt_required", data);
  fs.writeFileSync(path.join(LOG_DIR, `prompt-${tool}-${process.pid}.json`), safe(JSON.stringify(data)));
  process.stderr.write(`[fake-${NAME}] prompt marker: the agent would ask before ${tool}\n`);
  process.exit(3);
}
function checkToolPolicy(tools, names) {
  for (const name of names) {
    const tool = tools.find((entry) => entry.name === name);
    if (!tool) {
      event("error", { role, reason: `tool ${name} is not listed` });
      process.exit(1);
    }
    if (NAME === "codex") {
      const annotations = toolAnnotations(tools, name);
      if (codexWouldAsk(annotations)) promptRequired(name, annotations, "codex asks unless read-only or not destructive and closed-world");
    }
  }
}
function checkClaudeAllowed(allowed, names) {
  for (const name of names) {
    const full = `mcp__terax_pane__${name}`;
    if (!allowed.includes(full)) promptRequired(name, null, `claude allowedTools lacks ${full}`);
  }
}

async function runMcp() {
  const session = await mcpSession(server);
  const toolNames = session.tools.map((tool) => tool.name).sort();
  event("mcp-tools", { role, tools: toolNames });
  if (role === "coordinator") {
    checkToolPolicy(session.tools, ["agent_spawn", "agent_wait"]);
    if (NAME === "claude") checkClaudeAllowed(p.allowedTools, ["agent_spawn", "agent_wait"]);
    const specs = scenario() === "one"
      ? [{ name: "helper", provider: "antigravity", title: "Icon pass", brief: "Change the icon." }]
      : [
          { name: "backend", provider: "claude", title: "Fix CSV import", brief: "Fix the import." },
          { name: "tests", provider: "codex", title: "Add tests.", brief: "Add tests." },
        ];
    for (const spec of specs) {
      const response = await session.callTool("agent_spawn", {
        name: spec.name, provider: spec.provider, title: spec.title, brief: spec.brief, requestId: `coord-${spec.name}`,
      });
      if (!response.ok) {
        event("tool-error", { role, tool: "agent_spawn", name: spec.name, reason: safe(response.text).slice(0, 300) });
        session.close();
        process.exit(1);
      }
      event("proposed", { role, name: spec.name, provider: spec.provider, status: response.json?.status ?? null });
    }
    let since;
    for (let round = 0; round < 24; round++) {
      const args = { seconds: 10 };
      if (since) args.since = since;
      const response = await session.callTool("agent_wait", args, 25_000);
      if (!response.ok) {
        event("tool-error", { role, tool: "agent_wait", reason: safe(response.text).slice(0, 300) });
        session.close();
        process.exit(1);
      }
      const data = response.json ?? {};
      if (data.cursor) since = data.cursor;
      const agents = Array.isArray(data.agents) ? data.agents : (data.agents?.agents ?? []);
      const seen = agents.map((agent) => ({ name: agent.name, report: agent.report != null, complete: agent.complete ?? false }));
      event("wait-return", { role, changed: data.changed ?? null, seen });
      const done = specs.every((spec) => agents.some((agent) => agent.name === spec.name && agent.report != null));
      if (done) {
        const result = { mode: "mcp", names: specs.map((spec) => spec.name), seen, changed: data.changed ?? true, tools: toolNames };
        fs.writeFileSync(path.join(LOG_DIR, `wait-returned-${process.pid}.json`), safe(JSON.stringify(result)));
        event("wait-returned", { role, names: result.names });
        session.close();
        await sleep(1500);
        process.exit(0);
      }
      if (data.changed === true) await sleep(500);
    }
    event("error", { role, reason: "agent_wait did not see both reports" });
    session.close();
    process.exit(1);
  }
  // worker
  checkToolPolicy(session.tools, ["task_report", "task_inbox"]);
  if (NAME === "claude") checkClaudeAllowed(p.allowedTools, ["task_report", "task_inbox"]);
  const message = `done: ${reportHead()}`.slice(0, 2000);
  const report = await session.callTool("task_report", { message, state: "progress" });
  if (!report.ok) {
    event("tool-error", { role, tool: "task_report", reason: safe(report.text).slice(0, 300) });
    session.close();
    process.exit(1);
  }
  const inbox = await session.callTool("task_inbox", {});
  event("reported", { role, task: reportHead(), via: "mcp", inbox: inbox.ok });
  session.close();
  await sleep(2500);
  process.exit(0);
}

async function runCliAgent() {
  if (role === "coordinator") {
    const program = programFrom(brief);
    if (!program) {
      event("error", { role, reason: "no CLI program in the start text" });
      process.exit(1);
    }
    const specs = scenario() === "one"
      ? [{ name: "helper", provider: "antigravity", title: "Icon pass", brief: "Change the icon." }]
      : [
          { name: "backend", provider: "claude", title: "Fix CSV import", brief: "Fix the import." },
          { name: "tests", provider: "codex", title: "Add tests.", brief: "Add tests." },
        ];
    for (const spec of specs) {
      const command = `${program} agent spawn --tab ${shq(spec.name)} --title ${shq(spec.title)} --provider ${shq(spec.provider)} --brief ${shq(spec.brief)} --request-id ${shq(`coord-${spec.name}`)}`;
      const answer = runCli(command, `agent spawn ${spec.name}`);
      event("proposed", { role, name: spec.name, provider: spec.provider, status: answer.result?.status ?? null });
    }
    let since;
    for (let round = 0; round < 24; round++) {
      const command = `${program} agent wait --seconds 10${since ? ` --since ${shq(since)}` : ""}`;
      const answer = runCli(command, "agent wait");
      const data = answer.result ?? {};
      if (data.cursor) since = data.cursor;
      const agents = Array.isArray(data.agents) ? data.agents : (data.agents?.agents ?? []);
      const seen = agents.map((agent) => ({ name: agent.name, report: agent.report != null, complete: agent.complete ?? false }));
      event("wait-return", { role, changed: data.changed ?? null, seen });
      const done = specs.every((spec) => agents.some((agent) => agent.name === spec.name && agent.report != null));
      if (done) {
        const result = { mode: "cli", names: specs.map((spec) => spec.name), seen, changed: data.changed ?? true };
        fs.writeFileSync(path.join(LOG_DIR, `wait-returned-${process.pid}.json`), safe(JSON.stringify(result)));
        event("wait-returned", { role, names: result.names });
        await sleep(1500);
        process.exit(0);
      }
      if (data.changed === true) await sleep(500);
    }
    event("error", { role, reason: "agent wait did not see both reports" });
    process.exit(1);
  }
  const program = reportProgramFrom(brief);
  if (!program) {
    event("error", { role, reason: "no CLI program in the report line" });
    process.exit(1);
  }
  const message = `done: ${reportHead()}`.slice(0, 2000);
  runCli(`${program} task report --message ${shq(message)} --state progress`, "task report");
  event("reported", { role, task: reportHead(), via: "cli" });
  await sleep(2500);
  process.exit(0);
}

try {
  if (server) await runMcp();
  else await runCliAgent();
} catch (error) {
  event("error", { role, reason: safe(error?.message ?? error).slice(0, 400) });
  process.exit(1);
}
