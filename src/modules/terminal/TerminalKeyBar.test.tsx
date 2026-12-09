import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./lib/terminalSessionApi", () => ({
  writeToSession: vi.fn(),
  pressRowKey: vi.fn(),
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

  it("latches Ctrl, Alt and Shift and sends the rest as keys", () => {
    const by = Object.fromEntries(TERMINAL_KEYS.map((k) => [k.label, k]));
    expect(by).toMatchObject({
      Esc: { code: "Escape" },
      Tab: { code: "Tab" },
      Ctrl: { mod: "ctrl" },
      Alt: { mod: "alt" },
      Shift: { mod: "shift" },
      "^C": { data: "\x03" },
      "←": { code: "ArrowLeft" },
      "⏎": { code: "Enter" },
      Del: { code: "Delete" },
    });
    expect(by["S-Tab"]).toBeUndefined();
  });
});
