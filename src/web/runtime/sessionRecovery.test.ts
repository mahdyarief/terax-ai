import { describe, expect, it, vi } from "vitest";
import {
  createSessionRecovery,
  isSessionLost,
  watchSchemeFetch,
} from "./sessionRecovery";

function deps(responses: Array<"down" | number>) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (url: string) => {
    calls.push(url);
    const next = responses.shift() ?? 200;
    if (next === "down") throw new TypeError("Failed to fetch");
    return new Response(null, { status: next });
  });
  const reload = vi.fn();
  const sleeps: number[] = [];
  const sleep = vi.fn(async (ms: number) => {
    sleeps.push(ms);
  });
  return { fetchFn, reload, sleep, sleeps, calls };
}

describe("session recovery", () => {
  it("reloads as soon as the server answers again", async () => {
    const d = deps(["down", "down", 200]);
    const recovery = createSessionRecovery(d);
    await recovery.recover();
    expect(d.calls).toEqual(["/api/me", "/api/me", "/api/me"]);
    expect(d.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads on any answer, so an unpaired device reaches pairing", async () => {
    const d = deps([401]);
    await createSessionRecovery(d).recover();
    expect(d.reload).toHaveBeenCalledTimes(1);
  });

  it("backs off while the server is down, up to 10 s", async () => {
    const d = deps(["down", "down", "down", "down", "down", "down", 200]);
    await createSessionRecovery(d).recover();
    expect(d.sleeps).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);
  });

  it("runs once however many failures report a lost session", async () => {
    const d = deps(["down", 200]);
    const recovery = createSessionRecovery(d);
    await Promise.all([recovery.recover(), recovery.recover(), recovery.recover()]);
    expect(d.reload).toHaveBeenCalledTimes(1);
    expect(d.calls).toHaveLength(2);
  });

  it("does nothing once stopped (another tab took the session)", async () => {
    const d = deps([200]);
    const recovery = createSessionRecovery(d);
    recovery.stop();
    await recovery.recover();
    expect(d.fetchFn).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
  });
});

describe("isSessionLost", () => {
  it("is a 404 that names the session", () => {
    expect(isSessionLost(404, "Session not found.")).toBe(true);
    expect(isSessionLost(404, "Download not found.")).toBe(false);
    expect(isSessionLost(500, "Session not found.")).toBe(false);
  });
});

describe("watchSchemeFetch", () => {
  const answer = (status: number, body: string) =>
    vi.fn(async () => new Response(body, { status }));

  it("reports a scheme request refused for a lost session", async () => {
    const onLost = vi.fn();
    const fetchFn = watchSchemeFetch(answer(404, "Session not found."), onLost);
    const response = await fetchFn("/scheme/terax-pty/abc/poll", { method: "POST" });
    // The caller still reads the body it was given.
    expect(await response.text()).toBe("Session not found.");
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1));
  });

  it("ignores other 404s and other paths", async () => {
    const onLost = vi.fn();
    await watchSchemeFetch(answer(404, "Not found."), onLost)("/scheme/x/y");
    await watchSchemeFetch(answer(404, "Session not found."), onLost)("/api/me");
    await watchSchemeFetch(answer(200, "ok"), onLost)("/scheme/x/y");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onLost).not.toHaveBeenCalled();
  });
});
