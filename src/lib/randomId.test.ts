import { afterEach, describe, expect, it, vi } from "vitest";
import { randomId } from "./randomId";

describe("randomId", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is a v4 UUID", () => {
    expect(randomId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("works on plain HTTP, where randomUUID is missing", () => {
    // /app over http:// is not a secure context: no crypto.randomUUID.
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a),
    });
    const ids = new Set(Array.from({ length: 50 }, () => randomId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
