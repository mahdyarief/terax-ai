import { readFile } from "node:fs/promises";
import { TeraxGhostty } from "@terax/ghostty-core/adapted";
import { beforeAll, describe, expect, it } from "vitest";
import { AdaptedGhosttyTerminalModel } from "../AdaptedGhosttyTerminalModel";
import {
  applyStickyMods,
  encodeRowKey,
  NO_MODS,
  type RowKeyCode,
} from "./namedKey";

let model: AdaptedGhosttyTerminalModel;

beforeAll(async () => {
  const file = await readFile(
    new URL(
      "../../../../../packages/ghostty-core/adapted/ghostty-vt.wasm",
      import.meta.url,
    ),
  );
  const core = await TeraxGhostty.loadBytes(Uint8Array.from(file).buffer);
  model = new AdaptedGhosttyTerminalModel(core, {
    backend: "ghostty-webgpu",
    cols: 20,
    rows: 4,
  });
});

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const row = (code: RowKeyCode, mods: Partial<typeof NO_MODS> = {}) =>
  text(encodeRowKey(model, code, { ...NO_MODS, ...mods }));

describe("encodeRowKey", () => {
  it("sends the plain keys a phone keyboard lacks", () => {
    expect(row("Escape")).toBe("\x1b");
    expect(row("Tab")).toBe("\t");
    expect(row("Enter")).toBe("\r");
    expect(row("Space")).toBe(" ");
    expect(row("Backspace")).toBe("\x7f");
    expect(row("Delete")).toBe("\x1b[3~");
    expect(row("ArrowUp")).toBe("\x1b[A");
  });

  it("combines the latched modifiers", () => {
    expect(row("Tab", { shift: true })).toBe("\x1b[Z");
    expect(row("ArrowLeft", { ctrl: true })).toBe("\x1b[1;5D");
    expect(row("ArrowRight", { alt: true })).toBe("\x1b[1;3C");
    expect(row("ArrowUp", { ctrl: true, shift: true })).toBe("\x1b[1;6A");
  });

  it("follows the application cursor mode", () => {
    model.write(new TextEncoder().encode("\x1b[?1h"));
    expect(row("ArrowUp")).toBe("\x1bOA");
    model.write(new TextEncoder().encode("\x1b[?1l"));
  });
});

describe("applyStickyMods", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  it("makes control codes, capitals and Meta from a typed key", () => {
    expect(applyStickyMods(bytes("c"), { ...NO_MODS, ctrl: true })).toEqual(
      Uint8Array.of(3),
    );
    expect(applyStickyMods(bytes("a"), { ...NO_MODS, shift: true })).toEqual(
      bytes("A"),
    );
    expect(applyStickyMods(bytes("b"), { ...NO_MODS, alt: true })).toEqual(
      bytes("\x1bb"),
    );
    expect(applyStickyMods(bytes("1"), { ...NO_MODS, ctrl: true })).toEqual(
      bytes("1"),
    );
    expect(applyStickyMods(bytes("hi"), NO_MODS)).toEqual(bytes("hi"));
  });
});
