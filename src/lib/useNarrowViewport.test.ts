import { describe, expect, it } from "vitest";
import { NARROW_VIEWPORT_QUERY, watchNarrowViewport } from "./useNarrowViewport";

describe("watchNarrowViewport", () => {
  it("asks for the phone breakpoint", () => {
    expect(NARROW_VIEWPORT_QUERY).toBe("(max-width: 767px)");
  });

  it("reports the current state at once and follows changes", () => {
    const query = { matches: true, listeners: new Set<() => void>() };
    const seen: boolean[] = [];
    const stop = watchNarrowViewport(
      () => query.matches,
      (listener) => {
        query.listeners.add(listener);
        return () => query.listeners.delete(listener);
      },
      (narrow) => seen.push(narrow),
    );

    expect(seen).toEqual([true]);

    query.matches = false;
    for (const listener of query.listeners) listener();
    expect(seen).toEqual([true, false]);

    stop();
    expect(query.listeners.size).toBe(0);
    query.matches = true;
    expect(seen).toEqual([true, false]);
  });
});
