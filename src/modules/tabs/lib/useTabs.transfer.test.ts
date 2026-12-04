import { describe, expect, it } from "vitest";
import { attachTabsBySpace, detachTabsBySpace } from "./useTabs";

describe("detachTabsBySpace", () => {
  it("detaches all tabs for a space and keeps remaining", () => {
    const tabs = [
      { id: 1, spaceId: "a" },
      { id: 2, spaceId: "b" },
    ] as any;
    const { detached, remaining } = detachTabsBySpace(tabs, "a");
    expect(detached.map((t: any) => t.id)).toEqual([1]);
    expect(remaining.map((t: any) => t.id)).toEqual([2]);
  });

  it("returns empty detached when space has no tabs", () => {
    const tabs = [{ id: 9, spaceId: "z" }] as any;
    const { detached, remaining } = detachTabsBySpace(tabs, "a");
    expect(detached).toHaveLength(0);
    expect(remaining).toHaveLength(1);
  });
});

describe("attachTabsBySpace", () => {
  it("appends tabs for the space and returns the resulting active id", () => {
    const current = [{ id: 1, spaceId: "main" }] as any;
    const incoming = [{ id: 2, spaceId: "a" }] as any;
    const result = attachTabsBySpace(current, incoming, 1, null);
    expect(result.tabs.map((t: any) => t.id)).toEqual([1, 2]);
    expect(result.activeId).toBe(1);
  });

  it("uses the requested active id when the current active tab is absent", () => {
    const current = [{ id: 1, spaceId: "main" }] as any;
    const incoming = [{ id: 2, spaceId: "a" }] as any;
    const result = attachTabsBySpace(current, incoming, 99, 2);
    expect(result.activeId).toBe(2);
  });

  it("a_space_shown_while_active_gets_the_focus_even_if_another_space_s_tab_has_it", () => {
    // A page took two spaces: the first one's tab arrived first and took the
    // focus; the second is the active space, so its tab must be shown.
    const current = [{ id: 1, spaceId: "default" }] as never;
    const incoming = [{ id: 2, spaceId: "two" }] as never;
    const result = attachTabsBySpace(current, incoming, 1, 2);
    expect(result.activeId).toBe(2);
  });

  it("a_space_brought_here_shows_its_own_shell_not_the_page_s_own_space", () => {
    // The page's own space has the focus; the space brought over became the
    // active one before its tab arrived. Its tab, viewing the moved shell and
    // its replayed output, must be the one shown, not the page's fresh shell.
    const own = [{ id: 7, spaceId: "devB" }] as never;
    const brought = [
      { id: 3, spaceId: "default" },
      { id: 4, spaceId: "default" },
    ] as never;
    const result = attachTabsBySpace(own, brought, 7, 4);
    expect(result.activeId).toBe(4);
  });
});
