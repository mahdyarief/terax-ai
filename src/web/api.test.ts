import { afterEach, describe, expect, it, vi } from "vitest";
import { sendInput } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("sendInput", () => {
  it("sends a terminal's writes in order even when an earlier one is slow", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path: string, init: RequestInit) => {
        const text = new TextDecoder().decode(init.body as Uint8Array);
        if (text === "hello")
          await new Promise<void>((r) => (releaseFirst = r));
        order.push(text);
        return new Response(null, { status: 204 });
      }),
    );
    const enc = new TextEncoder();
    const first = sendInput(1, enc.encode("hello"));
    const second = sendInput(1, enc.encode("\r"));
    await Promise.resolve();
    await Promise.resolve();
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["hello", "\r"]);
  });
});
