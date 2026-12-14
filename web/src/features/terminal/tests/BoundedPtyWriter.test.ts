import { BoundedPtyWriter } from "@/features/terminal/lib/BoundedPtyWriter";
import { describe, expect, it, vi } from "vitest";

describe("BoundedPtyWriter", () => {
  it("counts an in-flight write toward the pending input limit", async () => {
    let finish = () => {};
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const writer = new BoundedPtyWriter(vi.fn());
    try {
      writer.attach({ id: 1, write });
      expect(writer.enqueue(new Uint8Array(256 * 1024))).toBe(true);
      expect(write).toHaveBeenCalledOnce();
      expect(writer.pendingBytes).toBe(256 * 1024);
      expect(writer.enqueue(Uint8Array.of(1))).toBe(false);
      finish();
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(writer.pendingBytes).toBe(192 * 1024);
      expect(writer.enqueue(Uint8Array.of(1))).toBe(true);
    } finally {
      writer.dispose();
      finish();
    }
  });

  it("reserves bounded space for native keys and adapted bytes behind a blocked paste", async () => {
    let finish = () => {};
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const write = vi.fn((_bytes: Uint8Array) => blocked);
    const onError = vi.fn();
    const writer = new BoundedPtyWriter(onError);
    const key = vi.fn(async (_id: number) => {});
    try {
      writer.attach({ id: 1, write });
      expect(writer.enqueue(new Uint8Array(256 * 1024))).toBe(true);
      expect(writer.enqueue({ byteLength: 128, run: key }, true)).toBe(true);
      expect(writer.enqueue(Uint8Array.of(3), true)).toBe(true);
      expect(writer.enqueue(new Uint8Array(8 * 1024), true)).toBe(false);
      expect(onError).toHaveBeenCalledOnce();

      finish();
      await vi.waitFor(() => expect(writer.pendingBytes).toBe(0));
      expect(key).toHaveBeenCalledWith(1);
      expect(write).toHaveBeenLastCalledWith(Uint8Array.of(3));
      expect(key.mock.invocationCallOrder[0]).toBeLessThan(
        write.mock.invocationCallOrder.at(-1) ?? 0,
      );
    } finally {
      writer.dispose();
      finish();
    }
  });

  it("splits a large paste into bounded writes without reordering bytes", async () => {
    const maxBatch = 64 * 1024;
    const paste = Uint8Array.from(
      { length: maxBatch * 2 + 13 },
      (_, i) => i % 251,
    );
    const tail = Uint8Array.of(13, 10);
    const write = vi.fn(async (_bytes: Uint8Array) => {});
    const onError = vi.fn();
    const writer = new BoundedPtyWriter(onError);
    try {
      expect(writer.enqueue(paste)).toBe(true);
      expect(writer.enqueue(tail)).toBe(true);
      writer.attach({ id: 1, write });
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(3));
      const chunks = write.mock.calls.map(([bytes]) => bytes);
      expect(chunks.map((bytes) => bytes.length)).toEqual([
        maxBatch,
        maxBatch,
        15,
      ]);
      expect(Buffer.concat(chunks).equals(Buffer.concat([paste, tail]))).toBe(
        true,
      );
      expect(writer.pendingBytes).toBe(0);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      writer.dispose();
    }
  });

  it("keeps an encoded native input between its surrounding byte writes", async () => {
    const calls: (number | string)[] = [];
    const paste = new Uint8Array(64 * 1024 + 1);
    const write = async (bytes: Uint8Array) => {
      calls.push(bytes.byteLength);
    };
    const run = vi.fn(async (id: number) => {
      calls.push(`native:${id}`);
    });
    const writer = new BoundedPtyWriter(vi.fn());
    try {
      expect(writer.enqueue(paste)).toBe(true);
      expect(writer.enqueue({ byteLength: 100, run })).toBe(true);
      expect(writer.enqueue(Uint8Array.of(13, 10))).toBe(true);
      writer.attach({ id: 1, write });
      await vi.waitFor(() => expect(writer.pendingBytes).toBe(0));
      expect(calls).toEqual([64 * 1024, 1, "native:1", 2]);
    } finally {
      writer.dispose();
    }
  });

  it("accepts exact bulk/interactive limits and rejects one byte over, counting multibyte/framing bytes", async () => {
    const onError = vi.fn();
    const writer = new BoundedPtyWriter(onError);
    try {
      // bracketed paste framing: ESC[200~ ... ESC[201~ around a 4-byte emoji payload
      const framed = new TextEncoder().encode(
        `\x1b[200~${"🔥".repeat(16)}\x1b[201~`,
      );
      expect(framed.byteLength).toBeGreaterThan(16 * 4);
      expect(writer.enqueue(framed)).toBe(true);
      const fill = 256 * 1024 - framed.byteLength;
      // enqueue while detached: exact remaining bulk fits
      expect(writer.enqueue(new Uint8Array(fill))).toBe(true);
      expect(writer.pendingBytes).toBe(256 * 1024);
      // +1 bulk rejected (paste/submit never borrow interactive reserve)
      expect(writer.enqueue(Uint8Array.of(1))).toBe(false);
      // interactive exact-fit at reserve boundary: +8KiB ok, +1 more rejected
      expect(writer.enqueue(new Uint8Array(8 * 1024), true)).toBe(true);
      expect(writer.pendingBytes).toBe(256 * 1024 + 8 * 1024);
      expect(writer.enqueue(Uint8Array.of(1), true)).toBe(false);
      expect(onError).toHaveBeenCalledTimes(2);
    } finally {
      writer.dispose();
    }
  });

  it("drains FIFO through a blocked sink and clear() cancels queued native entries without duplicate replay", async () => {
    let finish = () => {};
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const order: string[] = [];
    const write = vi.fn(async (bytes: Uint8Array) => {
      order.push(`bytes:${bytes.byteLength}:${bytes[0]}`);
      await blocked;
    });
    const run = vi.fn(async () => {
      order.push("native");
    });
    const cancel = vi.fn(() => {
      order.push("cancel");
    });
    const writer = new BoundedPtyWriter(vi.fn());
    try {
      writer.attach({ id: 3, write });
      expect(writer.enqueue(Uint8Array.of(1))).toBe(true); // in-flight, blocked
      expect(writer.enqueue({ byteLength: 10, run, cancel })).toBe(true);
      expect(writer.enqueue(Uint8Array.of(2, 3))).toBe(true);
      // clear before drain: queued native entry cancelled, byte tail dropped silently
      writer.clear();
      expect(writer.pendingBytes).toBe(1); // only in-flight remains counted
      finish();
      await vi.waitFor(() => expect(writer.pendingBytes).toBe(0));
      expect(run).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledOnce();
      // after clear, FIFO resumes cleanly (no duplicate partial replay)
      order.length = 0;
      expect(writer.enqueue(Uint8Array.of(9))).toBe(true);
      expect(writer.enqueue({ byteLength: 5, run })).toBe(true);
      await vi.waitFor(() => expect(writer.pendingBytes).toBe(0));
      expect(order).toEqual(["bytes:1:9", "native"]);
    } finally {
      writer.dispose();
      finish();
    }
  });
});
