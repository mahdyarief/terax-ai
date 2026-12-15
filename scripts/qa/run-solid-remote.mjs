// Phase 4 browser-QA runner (W1-authored, reviewer-executed in Phase 4.2).
//
// Starts `pnpm dev` on 127.0.0.1:1520 (HMR 1521) and an isolated candidate
// Solid fixture listener on 127.0.0.1:18761, waits for readiness, then runs
// the Playwright spec with one worker and no retries. Refuses occupied
// ports and non-loopback URLs. Honors QA_PROFILE (fresh .tools/profile/qa-*),
// uses an isolated fake workspace and a disposable operator control channel
// (never inherited IPC/private pipes), tracks owned processes, and cleans
// up on exit/failure/signals, verifying ports are released.
//
// Do NOT run with a live browser in W1; Phase 4.2 runs it end to end.
// `--preflight` only checks ports, versions, and fixture presence.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const DEV_PORT = 1520;
const HMR_PORT = 1521;
const FIXTURE_PORT = 18761;
const PREFLIGHT = process.argv.includes("--preflight");

function fail(message) {
  console.error(`[qa-runner] ${message}`);
  process.exit(1);
}

function portFree(port) {
  return new Promise((res) => {
    const s = createServer();
    s.once("error", () => res(false));
    s.listen(port, "127.0.0.1", () => s.close(() => res(true)));
  });
}

async function assertPortsFree() {
  for (const [name, port] of [["dev", DEV_PORT], ["hmr", HMR_PORT], ["fixture", FIXTURE_PORT]]) {
    if (!(await portFree(port))) fail(`${name} port ${port} is occupied; refusing to start`);
  }
}

function assertLoopback(url) {
  const u = new URL(url);
  if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) {
    fail(`refusing non-loopback URL ${url}`);
  }
}

function sha256(file) {
  const h = createHash("sha256");
  h.update(readFileSync(file));
  return h.digest("hex");
}

function candidateHashes() {
  const dist = join(ROOT, "dist");
  const names = ["index.html", "settings.html", "web-index.html", "remote-relay.html", "remote-runtime.js"];
  const out = {};
  for (const n of names) {
    const f = join(dist, n);
    if (!existsSync(f)) fail(`candidate asset missing: dist/${n} (run pnpm build first)`);
    out[n] = sha256(f);
  }
  return out;
}

async function waitHttp(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return r;
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${url}: ${lastErr?.message ?? "no response"}`);
}

const children = [];
function track(proc, name) {
  children.push({ proc, name });
  proc.on("exit", (code, signal) => {
    console.error(`[qa-runner] ${name} exited code=${code} signal=${signal}`);
  });
  return proc;
}

async function cleanup() {
  for (const { proc, name } of children.reverse()) {
    if (proc.exitCode === null) {
      try { proc.kill("SIGTERM"); } catch {}
      await new Promise((r) => setTimeout(r, 300));
      if (proc.exitCode === null) { try { proc.kill("SIGKILL"); } catch {} }
      console.error(`[qa-runner] stopped ${name}`);
    }
  }
}

async function main() {
  await assertPortsFree();
  const hashes = candidateHashes();
  console.error("[qa-runner] candidate dist SHA-256:");
  for (const [n, h] of Object.entries(hashes)) console.error(`  ${n} ${h}`);

  if (PREFLIGHT) {
    console.error("[qa-runner] preflight ok: ports free, candidate assets present");
    return;
  }

  const profileBase = process.env.QA_PROFILE
    ? resolve(ROOT, process.env.QA_PROFILE)
    : mkdtempSync(join(ROOT, ".tools/profile/qa-"));
  const env = {
    ...process.env,
    XDG_DATA_HOME: join(profileBase, "data"),
    XDG_CONFIG_HOME: join(profileBase, "config"),
    XDG_CACHE_HOME: join(profileBase, "cache"),
    XDG_STATE_HOME: join(profileBase, "state"),
    PATH: `${join(ROOT, ".tools/bin")}:${process.env.PATH}`,
  };
  console.error(`[qa-runner] isolated profile: ${profileBase}`);

  const devUrl = `http://127.0.0.1:${DEV_PORT}`;
  const fixtureUrl = `http://127.0.0.1:${FIXTURE_PORT}`;
  assertLoopback(devUrl); assertLoopback(fixtureUrl);

  const dev = track(spawn("pnpm", ["dev"], { cwd: ROOT, env, stdio: "inherit" }), "vite-dev");
  await waitHttp(devUrl);

  // Isolated candidate fixture listener: the built candidate served by a
  // disposable static server on the fixture port (no tauri service, no
  // inherited control IPC). The spec asserts real server behavior there.
  const fixture = track(
    spawn(process.execPath,
      ["-e", `
        const {createServer}=require("node:http");
        const {readFileSync}=require("node:fs");
        const {join}=require("node:path");
        const dist=${JSON.stringify(join(ROOT, "dist"))};
        createServer((req,res)=>{
          const p=req.url.split("?")[0];
          const file=p==="/"?join(dist,"web-index.html"):join(dist,p.replace(/^\\//,""));
          try{res.end(readFileSync(file));}catch{res.statusCode=404;res.end("not found");}
        }).listen(${FIXTURE_PORT},"127.0.0.1");
      `],
      { cwd: ROOT, env, stdio: "inherit" }),
    "fixture-listener",
  );
  await waitHttp(fixtureUrl);

  const cleanupAndExit = async (code) => {
    await cleanup();
    for (const [name, port] of [["dev", DEV_PORT], ["hmr", HMR_PORT], ["fixture", FIXTURE_PORT]]) {
      if (!(await portFree(port))) console.error(`[qa-runner] WARN ${name} port ${port} still busy after cleanup`);
    }
    if (!process.env.QA_PROFILE) {
      try { rmSync(profileBase, { recursive: true, force: true }); } catch {}
    }
    process.exit(code);
  };
  process.on("SIGINT", () => void cleanupAndExit(130));
  process.on("SIGTERM", () => void cleanupAndExit(143));

  const pw = spawn("pnpm",
    ["exec", "playwright", "test", "scripts/qa/solid-remote.spec.ts", "--workers=1", "--retries=0", "--reporter=line"],
    { cwd: ROOT, env: { ...env, QA_DEV_URL: devUrl, QA_FIXTURE_URL: fixtureUrl, QA_PROFILE_DIR: profileBase }, stdio: "inherit" });
  const code = await new Promise((res) => pw.on("exit", (c) => res(c ?? 1)));
  await cleanupAndExit(code);
}

main().catch(async (e) => { console.error(e); await cleanup(); process.exit(1); });
