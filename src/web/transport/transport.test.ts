import { describe, expect, it, vi } from "vitest";
import { createEventStreamParser, FetchEventSource } from "./fetchEventSource";
import { carriedPath, createSocketTransport } from "./socketFetch";

class FakeSocket {
  readyState = 0;
  binaryType = "";
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  text(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  binary(id: number, text: string) {
    const body = new TextEncoder().encode(text);
    const data = new Uint8Array(4 + body.length);
    new DataView(data.buffer).setUint32(0, id);
    data.set(body, 4);
    this.onmessage?.({ data: data.buffer });
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const fallbackFetch = vi.fn(async () => new Response("fallback"));
  const transport = createSocketTransport({
    socketUrl: "ws://h/api/ws",
    origin: "http://h",
    makeSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket as unknown as WebSocket;
    },
    fallbackFetch: fallbackFetch as unknown as typeof fetch,
  });
  return { sockets, fallbackFetch, transport };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("socket transport", () => {
  it("mirrors the server's list of carried routes", () => {
    expect(carriedPath("/api/app/invoke")).toBe(true);
    expect(carriedPath("/scheme/terax-pty/s/poll")).toBe(true);
    expect(carriedPath("/api/pair")).toBe(false);
    expect(carriedPath("/api/ws")).toBe(false);
    expect(carriedPath("/api/app/upload")).toBe(false);
    expect(carriedPath("/api/app/download/t")).toBe(false);
    expect(carriedPath("/assets/x.js")).toBe(false);
  });

  it("carries a request as numbered frames and streams its body", async () => {
    const { sockets, transport } = setup();
    const pending = transport.fetch("/api/app/invoke", {
      method: "POST",
      headers: { "X-Terax-Remote": "1", "Content-Type": "application/json" },
      body: '{"cmd":"x"}',
    });
    await tick();
    const [socket] = sockets;
    const sent = socket.sent[0] as { id: number; body: string };
    expect(sent).toMatchObject({ t: "req", method: "POST", path: "/api/app/invoke" });
    expect(atob(sent.body)).toBe('{"cmd":"x"}');
    socket.text({
      t: "head",
      id: sent.id,
      status: 200,
      headers: [["content-type", "application/json"]],
    });
    socket.binary(sent.id, '{"ok"');
    socket.binary(sent.id, ":1}");
    socket.text({ t: "end", id: sent.id });
    const response = await pending;
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ ok: 1 });
  });

  it("sends uncarried routes and other origins as plain fetches", async () => {
    const { sockets, fallbackFetch, transport } = setup();
    await transport.fetch("/api/pair", { method: "POST", body: "{}" });
    await transport.fetch("https://elsewhere/api/me");
    await transport.fetch("/assets/x.js");
    expect(fallbackFetch).toHaveBeenCalledTimes(3);
    expect(sockets).toHaveLength(0);
  });

  it("falls back to fetch when the socket cannot open", async () => {
    const fallbackFetch = vi.fn(async () => new Response("fallback"));
    const transport = createSocketTransport({
      socketUrl: "ws://h/api/ws",
      origin: "http://h",
      makeSocket: () => {
        const socket = new FakeSocket();
        queueMicrotask(() => socket.close());
        return socket as unknown as WebSocket;
      },
      fallbackFetch: fallbackFetch as unknown as typeof fetch,
    });
    expect(await (await transport.fetch("/api/me")).text()).toBe("fallback");
  });

  it("cancels on abort and fails pending requests when the socket drops", async () => {
    const { sockets, transport } = setup();
    const abort = new AbortController();
    const aborted = transport.fetch("/api/tabs", { signal: abort.signal });
    const dropped = transport.fetch("/api/me");
    await tick();
    const [socket] = sockets;
    const abortedId = (socket.sent[0] as { id: number }).id;
    abort.abort();
    await expect(aborted).rejects.toBeDefined();
    expect(socket.sent).toContainEqual({ t: "cancel", id: abortedId });
    socket.close();
    await expect(dropped).rejects.toThrow("lost");
  });
});

describe("event streams over fetch", () => {
  it("parses events split across chunks", () => {
    const events: unknown[] = [];
    const feed = createEventStreamParser((event) => events.push(event));
    const bytes = (text: string) => new TextEncoder().encode(text);
    feed(bytes(": ping\n\nevent: tabs\ndata: a"));
    feed(bytes("b\ndata: c\r"));
    feed(bytes("\n\nretry: 10\nid: 4\n\n"));
    expect(events).toEqual([
      { type: "tabs", data: "ab\nc", id: undefined, retry: undefined },
      { type: "", data: undefined, id: "4", retry: 10 },
    ]);
  });

  it("dispatches named events and closes for good on a refused stream", async () => {
    let send!: (text: string) => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (text) => controller.enqueue(new TextEncoder().encode(text));
      },
    });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(body, { headers: { "content-type": "text/event-stream" } }),
      );
    const source = new FetchEventSource("/api/tabs", fetchFn);
    const opened = new Promise((resolve) => {
      source.onopen = resolve;
    });
    await opened;
    expect(source.readyState).toBe(FetchEventSource.OPEN);
    const got = new Promise<string>((resolve) =>
      source.addEventListener("tabs", (event) =>
        resolve((event as MessageEvent).data),
      ),
    );
    send("event: tabs\ndata: [1]\n\n");
    expect(await got).toBe("[1]");
    source.close();

    const refused = new FetchEventSource(
      "/api/app/callbacks",
      vi.fn().mockResolvedValue(new Response("gone", { status: 404 })),
    );
    await new Promise((resolve) => {
      refused.onerror = resolve;
    });
    expect(refused.readyState).toBe(FetchEventSource.CLOSED);
  });
});

describe("socket watchdog", () => {
  it("pings a quiet socket and drops one that never answers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { sockets, transport } = setup();
      const held = transport.fetch("http://h/api/app/invoke", {
        method: "POST",
        body: "{}",
      });
      const outcome = held.then(
        () => "answered",
        (error: unknown) => String(error),
      );
      await tick();
      await tick();
      const first = sockets[0];
      expect(first.sent.some((f) => f.t === "req")).toBe(true);

      // Quiet but alive: the pong keeps it.
      vi.advanceTimersByTime(15000);
      expect(first.sent.filter((f) => f.t === "ping")).toHaveLength(1);
      first.text({ t: "pong" });
      vi.advanceTimersByTime(10000);
      expect(first.readyState).toBe(1);

      // Dead: no answer to the next ping, so the held request fails.
      vi.advanceTimersByTime(15000);
      expect(first.sent.filter((f) => f.t === "ping")).toHaveLength(2);
      vi.advanceTimersByTime(10000);
      expect(first.readyState).toBe(3);
      expect(await outcome).toContain("connection to Terax was lost");

      // The next request opens a new socket.
      void transport.fetch("http://h/api/app/invoke", {
        method: "POST",
        body: "{}",
      });
      await tick();
      await tick();
      expect(sockets).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
