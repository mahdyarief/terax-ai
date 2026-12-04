import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const { selectHostedSpaces, useSpaces, viewChanges } = await import(
  "./useSpaces"
);

describe("selectHostedSpaces", () => {
  it("filters spaces hosted by the given window", () => {
    const spaces = [
      { id: "a", view: "main" },
      { id: "b", view: "space-b" },
    ] as any;
    expect(selectHostedSpaces(spaces, "main").map((s) => s.id)).toEqual(["a"]);
  });

  it("treats missing view as main", () => {
    const spaces = [{ id: "c" }, { id: "d", view: "space-d" }] as any;
    expect(selectHostedSpaces(spaces, "main").map((s) => s.id)).toEqual(["c"]);
  });
});

describe("viewChanges", () => {
  it("a_registry_read_started_before_a_move_can_tell_it_is_stale", async () => {
    useSpaces.setState({ spaces: [{ id: "a", view: "main" }] } as never);
    const before = viewChanges();
    await useSpaces.getState().assignSpaceToWindow("a", "space-a");
    expect(viewChanges()).toBe(before + 1);
  });
});
