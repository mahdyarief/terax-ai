import { NO_MODS } from "@/modules/terminal/ghostty/input/namedKey";
import { afterEach, describe, expect, it } from "vitest";
import { applyLatchedMods, getStickyMods, setStickyMods } from "./stickyMods";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("sticky modifiers", () => {
  afterEach(() => setStickyMods(NO_MODS));

  it("passes keys through while none is latched", () => {
    expect(applyLatchedMods(bytes("c"))).toEqual(bytes("c"));
  });

  it("turns the next letter into its control code, either case, then releases", () => {
    setStickyMods({ ...NO_MODS, ctrl: true });
    expect(applyLatchedMods(bytes("c"))).toEqual(Uint8Array.of(3));
    expect(getStickyMods()).toEqual(NO_MODS);
    setStickyMods({ ...NO_MODS, ctrl: true });
    expect(applyLatchedMods(bytes("D"))).toEqual(Uint8Array.of(4));
  });

  it("combines Alt with Ctrl as Escape then the control code", () => {
    setStickyMods({ ctrl: true, alt: true, shift: false });
    expect(applyLatchedMods(bytes("x"))).toEqual(Uint8Array.of(0x1b, 0x18));
    expect(getStickyMods()).toEqual(NO_MODS);
  });

  it("releases on a key with no control code and sends it unchanged", () => {
    setStickyMods({ ...NO_MODS, ctrl: true });
    expect(applyLatchedMods(bytes("1"))).toEqual(bytes("1"));
    expect(getStickyMods()).toEqual(NO_MODS);
  });
});
