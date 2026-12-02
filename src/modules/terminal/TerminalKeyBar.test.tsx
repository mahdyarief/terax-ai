import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./lib/terminalSessionApi", () => ({
  writeToSession: vi.fn(),
  pasteIntoSession: vi.fn(),
  leafGridSelection: vi.fn(() => null),
}));

import { TERMINAL_KEYS, TerminalKeyBar } from "./TerminalKeyBar";

describe("TerminalKeyBar", () => {
  it("offers the keys a phone keyboard lacks", () => {
    const html = renderToStaticMarkup(<TerminalKeyBar leafId={1} />);
    for (const { label } of TERMINAL_KEYS) expect(html).toContain(`>${label}<`);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain(">Copy<");
    expect(html).toContain(">Paste<");
  });

  it("sends Escape, Tab and the cursor keys as their escape sequences", () => {
    const data = Object.fromEntries(
      TERMINAL_KEYS.map((k) => [k.label, k.data]),
    );
    expect(data).toMatchObject({
      Esc: "\x1b",
      Tab: "\t",
      Ctrl: null,
      "↑": "\x1b[A",
      "←": "\x1b[D",
      "⇧Tab": "\x1b[Z",
      "^C": "\x03",
      "⏎": "\r",
      Space: " ",
      "⌫": "\x7f",
      Del: "\x1b[3~",
    });
  });
});
