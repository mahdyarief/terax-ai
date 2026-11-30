import { afterEach, describe, expect, it } from "vitest";
import {
  applyStickyCtrl,
  isStickyCtrlArmed,
  setStickyCtrl,
} from "./stickyCtrl";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("sticky Ctrl", () => {
  afterEach(() => setStickyCtrl(false));

  it("passes keys through while not armed", () => {
    expect(applyStickyCtrl(bytes("c"))).toEqual(bytes("c"));
  });

  it("turns the next letter into its control code, either case, then disarms", () => {
    setStickyCtrl(true);
    expect(applyStickyCtrl(bytes("c"))).toEqual(Uint8Array.of(3));
    expect(isStickyCtrlArmed()).toBe(false);
    setStickyCtrl(true);
    expect(applyStickyCtrl(bytes("D"))).toEqual(Uint8Array.of(4));
  });

  it("disarms on a key with no control code and sends it unchanged", () => {
    setStickyCtrl(true);
    expect(applyStickyCtrl(bytes("1"))).toEqual(bytes("1"));
    expect(isStickyCtrlArmed()).toBe(false);
  });
});
