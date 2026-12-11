import { describe, expect, it } from "vitest";
import { composerKeyAction } from "./composer";

const key = (k: string, shiftKey = false, composing = false) => ({
  key: k,
  shiftKey,
  composing,
});

describe("typing area keys", () => {
  it("sends the line on Enter and keeps Shift+Enter as a new line", () => {
    expect(composerKeyAction(key("Enter"), "ls -la", false)).toEqual({
      kind: "submit",
    });
    expect(composerKeyAction(key("Enter"), "", false)).toEqual({
      kind: "submit",
    });
    expect(composerKeyAction(key("Enter", true), "ls", false)).toBeNull();
  });

  it("passes editing keys to the terminal only while nothing is typed", () => {
    expect(composerKeyAction(key("ArrowUp"), "", false)).toEqual({
      kind: "key",
      code: "ArrowUp",
    });
    expect(composerKeyAction(key("Backspace"), "", false)).toEqual({
      kind: "key",
      code: "Backspace",
    });
    expect(composerKeyAction(key("ArrowUp"), "git", false)).toBeNull();
    expect(composerKeyAction(key("Backspace"), "g", false)).toBeNull();
  });

  it("hands a character to the latched modifiers", () => {
    expect(composerKeyAction(key("c"), "", true)).toEqual({
      kind: "char",
      char: "c",
    });
    expect(composerKeyAction(key("c"), "", false)).toBeNull();
  });

  it("leaves an input method's composition alone", () => {
    expect(composerKeyAction(key("Enter", false, true), "", false)).toBeNull();
  });
});
