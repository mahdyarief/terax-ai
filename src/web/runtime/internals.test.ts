import { describe, expect, it, vi } from "vitest";
import {
  createTauriInternals,
  decodeRelayPayload,
  fetchRetryingRateLimit,
} from "./internals";

describe("createTauriInternals", () => {
  it("dispatches JSON and raw invokes to /api/app/invoke", async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (headers.get("X-Terax-Cmd") === "fs_write_file") {
          return new Response(new Uint8Array([9, 8]).buffer, {
            status: 200,
            headers: { "Content-Type": "application/octet-stream" },
          });
        }
        return new Response(JSON.stringify(["bash"]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );

    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const shells = await tauriInternals.invoke("pty_list_shells", {});
    expect(shells).toEqual(["bash"]);
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/app/invoke",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          session: "sess-1",
          cmd: "pty_list_shells",
          args: {},
        }),
      }),
    );

    const raw = await tauriInternals.invoke(
      "fs_write_file",
      new Uint8Array([1, 2, 3]),
    );
    expect(raw).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(raw as ArrayBuffer))).toEqual([9, 8]);
  });

  it("retries a command the rate limit refused, and gives up on other 429s", async () => {
    // A page booting sends ~110 invokes in its first seconds, so a handoff
    // right after (the Monitor switcher) crossed the per-device limit and its
    // registry write, emit and tab publish were silently dropped. A refused
    // call does not count against the limit, so it gets through once the
    // window moves on.
    let refusals = 2;
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const cmd = JSON.parse(String(init?.body)).cmd;
      if (cmd === "too_many_sessions") {
        return new Response("Too many active remote app sessions.", { status: 429 });
      }
      if (refusals > 0) {
        refusals -= 1;
        return new Response("Too many commands; slow down.", { status: 429 });
      }
      return new Response(JSON.stringify("ok"), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const sleeps: number[] = [];
    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    await expect(tauriInternals.invoke("remote_access_status", {})).resolves.toBe("ok");
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);

    await expect(tauriInternals.invoke("too_many_sessions", {})).rejects.toThrow(
      "Too many active remote app sessions.",
    );
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it("stops retrying once the rate limit has had a full window", async () => {
    const fetchFn = vi.fn(
      async () => new Response("Too many commands; slow down.", { status: 429 }),
    );
    const sleeps: number[] = [];
    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(tauriInternals.invoke("plugin:store|set", {})).rejects.toThrow(
      "Too many commands",
    );
    // Long enough to cover the server's 10 s window, and no longer.
    const waited = sleeps.reduce((a, b) => a + b, 0);
    expect(waited).toBeGreaterThanOrEqual(10_000);
    expect(waited).toBeLessThan(15_000);
  });

  it("reports a command refused for a lost session, and nothing else", async () => {
    const answers = [
      new Response("Session not found.", { status: 404 }),
      new Response("No such file.", { status: 404 }),
    ];
    const fetchFn = vi.fn(async () => answers.shift() as Response);
    const onSessionLost = vi.fn();
    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: fetchFn as unknown as typeof fetch,
      onSessionLost,
    });
    await expect(tauriInternals.invoke("pty_list_shells", {})).rejects.toThrow(
      "Session not found.",
    );
    expect(onSessionLost).toHaveBeenCalledTimes(1);
    await expect(tauriInternals.invoke("fs_read_file", {})).rejects.toThrow();
    expect(onSessionLost).toHaveBeenCalledTimes(1);
  });

  it("a_failed_command_names_itself_even_when_the_server_said_nothing", async () => {
    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: (async () =>
        new Response("", { status: 502 })) as unknown as typeof fetch,
    });
    await expect(tauriInternals.invoke("pty_resize", {})).rejects.toThrow(
      "pty_resize failed (HTTP 502)",
    );
  });

  it("a_command_the_lost_link_dropped_says_which_one_it_was", async () => {
    const { tauriInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-1", label: "remote-0" }),
      waitForSession: async () => ({ id: "sess-1", label: "remote-0" }),
      fetchFn: (async () => {
        throw new TypeError("The connection to Terax was lost.");
      }) as unknown as typeof fetch,
    });
    const error = await tauriInternals.invoke("pty_view", {}).catch((e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toContain("The connection to Terax was lost.");
    expect(String(error)).toContain("pty_view");
  });

  it("lets the session bootstrap retry the rate limit too", async () => {
    // A reload right after a burst (boot, then a new tab) had its new session
    // refused, and the page waited on a session that never came.
    let refusals = 1;
    const fetchFn = vi.fn(async () => {
      if (refusals-- > 0) {
        return new Response("Too many commands; slow down.", { status: 429 });
      }
      return new Response("{}", { status: 200 });
    });
    const res = await fetchRetryingRateLimit(
      fetchFn as unknown as typeof fetch,
      "/api/app/session",
      { method: "POST" },
      async () => {},
    );
    expect(res.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("handles callbacks, convertFileSrc, window stubs and unlisten", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response("null", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const { tauriInternals, eventPluginInternals } = createTauriInternals({
      getSession: () => ({ id: "sess-2", label: "remote-1" }),
      waitForSession: async () => ({ id: "sess-2", label: "remote-1" }),
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const hits: unknown[] = [];
    const onceId = tauriInternals.transformCallback((d) => hits.push(d), true);
    tauriInternals.runCallback(onceId, { a: 1 });
    tauriInternals.runCallback(onceId, { a: 2 });
    expect(hits).toEqual([{ a: 1 }]);

    expect(tauriInternals.convertFileSrc("poll", "terax-pty")).toBe(
      "/scheme/terax-pty/sess-2/poll",
    );
    expect(tauriInternals.convertFileSrc("/home/dy/a.png")).toBe(
      "/scheme/asset/sess-2/%2Fhome%2Fdy%2Fa.png",
    );

    expect(await tauriInternals.invoke("plugin:window|is_maximized")).toBe(
      false,
    );
    expect(await tauriInternals.invoke("plugin:window|show")).toBeNull();

    eventPluginInternals.unregisterListener("fs:changed", 42);
    await Promise.resolve();
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/app/invoke",
      expect.objectContaining({
        body: JSON.stringify({
          session: "sess-2",
          cmd: "plugin:event|unlisten",
          args: { event: "fs:changed", eventId: 42 },
        }),
      }),
    );
  });

  it("reconstructs binary ArrayBuffer payloads for relayed Channels", () => {
    const encoded = Array.from(new TextEncoder().encode('{"jsonrpc":"2.0"}'));
    const decoded = decodeRelayPayload({
      __rawMessage: true,
      index: 0,
      message: encoded,
    }) as { index: number; message: ArrayBuffer };
    expect(decoded.index).toBe(0);
    expect(decoded.message).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(decoded.message)).toBe('{"jsonrpc":"2.0"}');

    const raw = decodeRelayPayload({
      __rawPayload: true,
      data: [1, 2, 3],
    }) as ArrayBuffer;
    expect(raw).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(raw))).toEqual([1, 2, 3]);
  });
});
