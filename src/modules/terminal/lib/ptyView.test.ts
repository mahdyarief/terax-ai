import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const { applyReplayEvents, decodeReplayOutput, replayWithoutReplies, viewPty } =
  await import("./ptyView");

describe("viewPty", () => {
  it("a_gone_shell_lets_the_pane_start_a_new_one", async () => {
    invoke.mockRejectedValueOnce("no terminal 21");
    await expect(viewPty(21)).resolves.toBeNull();
  });

  it("a_gone_shell_is_recognised_through_the_browser_runtime_s_error", async () => {
    invoke.mockRejectedValueOnce(new Error("no terminal 21"));
    await expect(viewPty(21)).resolves.toBeNull();
  });

  it("a_lost_link_is_not_a_gone_shell", async () => {
    // The page's socket dropped: the shell still runs on the host, so the
    // pane must not open a new one in its place.
    invoke.mockRejectedValueOnce(
      new TypeError("The connection to Terax was lost."),
    );
    await expect(viewPty(21)).rejects.toThrow("connection to Terax was lost");
  });
});

describe("pty replay", () => {
  it("decodes base64 output and applies resize in order", () => {
    const written: Uint8Array[] = [];
    const resized: Array<[number, number]> = [];
    applyReplayEvents(
      {
        write: (bytes) => written.push(bytes),
        resize: (cols, rows) => resized.push([cols, rows]),
      },
      [
        { kind: "output", data: btoa("hello") },
        { kind: "resize", cols: 100, rows: 30 },
        { kind: "output", data: btoa("!") },
      ],
    );
    expect(written.map((bytes) => new TextDecoder().decode(bytes))).toEqual([
      "hello",
      "!",
    ]);
    expect(resized).toEqual([[100, 30]]);
    expect(decodeReplayOutput(btoa("x"))).toEqual(new Uint8Array([120]));
  });

  it("refuses replays that cannot be applied to a real terminal", () => {
    const model = { write: () => {}, resize: () => {} };
    expect(() =>
      applyReplayEvents(model, [{ kind: "resize", cols: 0, rows: 30 }]),
    ).toThrow();
    expect(() =>
      applyReplayEvents(model, [{ kind: "resize", cols: 80, rows: -1 }]),
    ).toThrow();
  });

  it("refuses replay output that is not base64", () => {
    expect(() => decodeReplayOutput("not base64!")).toThrow();
  });

  it("never answers the queries a replay holds, then answers live ones", () => {
    // A model that answers a device-attributes query to its current sink.
    let sink: ((bytes: Uint8Array) => void) | null = null;
    const model = {
      write: (bytes: Uint8Array) => {
        if (new TextDecoder().decode(bytes).includes("\x1b[c")) {
          sink?.(new TextEncoder().encode("\x1b[?62;22c"));
        }
      },
      resize: () => {},
      setReplySink: (next: ((bytes: Uint8Array) => void) | null) => {
        sink = next;
      },
    };
    const toPty: string[] = [];
    replayWithoutReplies(
      model,
      [{ kind: "output", data: btoa("\x1b[c") }],
      (bytes) => toPty.push(new TextDecoder().decode(bytes)),
    );
    expect(toPty).toEqual([]);
    model.write(new TextEncoder().encode("\x1b[c"));
    expect(toPty).toEqual(["\x1b[?62;22c"]);
  });
});
