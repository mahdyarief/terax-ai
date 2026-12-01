import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtySession } from "@/modules/terminal/lib/pty-bridge";
import { BoundedPtyWriter, INPUT_STALL_MS } from "./useGhosttyTerminalSession";

function ptyWith(write: PtySession["write"]): PtySession {
  return { write } as PtySession;
}

describe("BoundedPtyWriter", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says nothing when a write settles quickly", async () => {
    const stalls: boolean[] = [];
    const writer = new BoundedPtyWriter(
      () => {},
      (stalled) => stalls.push(stalled),
    );
    writer.attach(ptyWith(() => Promise.resolve()));
    writer.enqueue(new Uint8Array([97]));
    await vi.advanceTimersByTimeAsync(INPUT_STALL_MS * 2);
    expect(stalls).toEqual([]);
  });

  it("reports a write that does not settle, and clears it once it does", async () => {
    const stalls: boolean[] = [];
    let settle: () => void = () => {};
    const sent: number[] = [];
    const writer = new BoundedPtyWriter(
      () => {},
      (stalled) => stalls.push(stalled),
    );
    writer.attach(
      ptyWith((data) => {
        sent.push((data as Uint8Array).byteLength);
        return new Promise<void>((resolve) => {
          settle = resolve;
        });
      }),
    );
    writer.enqueue(new Uint8Array([97]));
    writer.enqueue(new Uint8Array([98, 99]));
    await vi.advanceTimersByTimeAsync(INPUT_STALL_MS - 1);
    expect(stalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stalls).toEqual([true]);
    // The later keystrokes wait behind the held write; none is dropped.
    expect(sent).toEqual([1]);

    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(stalls).toEqual([true, false]);
    expect(sent).toEqual([1, 2]);
  });
});
