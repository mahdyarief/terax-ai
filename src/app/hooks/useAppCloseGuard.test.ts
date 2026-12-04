import { describe, expect, it } from "vitest";
import {
  CLOSE_FLUSH_TIMEOUT_MS,
  canOptOutOfAppClosePrompt,
  closeAfterFlush,
  privateShellLeaves,
} from "./useAppCloseGuard";

describe("canOptOutOfAppClosePrompt", () => {
  it("offers the opt-out when a running process is the only blocker", () => {
    expect(
      canOptOutOfAppClosePrompt({ dirtyEditors: 0, busyTerminal: true }),
    ).toBe(true);
  });

  it("withholds the opt-out whenever unsaved changes are also at stake", () => {
    expect(
      canOptOutOfAppClosePrompt({ dirtyEditors: 1, busyTerminal: true }),
    ).toBe(false);
    expect(
      canOptOutOfAppClosePrompt({ dirtyEditors: 2, busyTerminal: false }),
    ).toBe(false);
  });
});

describe("closeAfterFlush", () => {
  it("closes straight away when chat history was saved", () => {
    expect(closeAfterFlush({ ok: true }, false)).toBe("close");
  });

  it("keeps the window open once, with an error, when saving failed", () => {
    expect(closeAfterFlush({ ok: false }, false)).toBe("warn");
  });

  it("never traps the user: after the warning every close request closes", () => {
    expect(closeAfterFlush({ ok: false }, true)).toBe("close");
  });

  it("bounds how long closing waits for the disk", () => {
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
  });
});

describe("privateShellLeaves", () => {
  it("a_closing_window_s_private_shells_are_the_ones_nobody_can_reach_again", () => {
    const tabs = [
      {
        id: 1,
        kind: "terminal",
        private: true,
        paneTree: {
          kind: "split",
          id: 9,
          dir: "row",
          children: [
            { kind: "leaf", id: 10 },
            { kind: "leaf", id: 11 },
          ],
        },
      },
      { id: 2, kind: "terminal", paneTree: { kind: "leaf", id: 20 } },
      { id: 3, kind: "editor", path: "/a" },
    ] as never;
    expect(privateShellLeaves(tabs)).toEqual([10, 11]);
  });
});
