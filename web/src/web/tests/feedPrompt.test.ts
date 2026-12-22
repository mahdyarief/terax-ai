import { readFile } from "node:fs/promises";
import { TeraxGhostty } from "@terax/ghostty-core/adapted";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AdaptedGhosttyTerminalModel } from "@/features/terminal/ghostty/AdaptedGhosttyTerminalModel";
import { ghosttyWasmPath } from "@/features/terminal/tests/ghosttyWasmPath";
import { RemoteTerminalFeed } from "../terminal/feed";

// What bash with the shell integration prints: at its start, then on SIGWINCH.
const TEXT = "dy@machine:~/code/project$";
const PROMPT = `\x1b[01;32mdy@machine\x1b[00m:~/code/project$ \x1b]133;B\x1b\\`;
const START = `\x1b]133;D;0\x1b\\\x1b]133;A\x1b\\\x1b[?2004h${PROMPT}`;
const REDRAW = `\r\x1b[K\r${PROMPT}`;

let core: TeraxGhostty;
let model: AdaptedGhosttyTerminalModel;
let feed: RemoteTerminalFeed;
beforeAll(async () => {
  const file = await readFile(ghosttyWasmPath("ghostty-vt.wasm"));
  core = await TeraxGhostty.loadBytes(Uint8Array.from(file).buffer);
});
beforeEach(() => {
  model = new AdaptedGhosttyTerminalModel(core, { backend: "ghostty-webgpu", cols: 80, rows: 24 });
  feed = new RemoteTerminalFeed(model);
});
afterEach(() => model.dispose());

const meta = (cols: number, rows: number, sizes?: [number, number, number][]) =>
  feed.meta({ cols, rows, truncated: false, theme: null, sizes });
const screen = () => model.readText(60).trim();

describe("an idle prompt in the browser (real Ghostty core)", () => {
  it("stands once after a second snapshot, in its first line", () => {
    for (let visit = 0; visit < 3; visit += 1) {
      meta(80, 24);
      feed.snapshot("1", btoa(START));
      expect(screen()).toBe(TEXT);
      expect(model.cursor().y).toBe(0);
    }
  });

  it("keeps the page's cursor and colors through the reset", () => {
    model.setCursorOptions("bar", true);
    model.setColors(0x112233, 0x445566, 0x778899, Array.from({ length: 16 }, (_, i) => i));
    const look = () => {
      const { style, blinking } = model.cursor();
      const cells = model.renderCells();
      return { style, blinking, background: [...cells.background(79)], foreground: [...cells.foreground(79)] };
    };
    const before = look();
    expect(before).toEqual({ style: "bar", blinking: true, background: [0x44, 0x55, 0x66], foreground: [0x11, 0x22, 0x33] });
    meta(80, 24);
    feed.snapshot("1", btoa(START));
    expect(look()).toEqual(before);
  });

  it("is drawn at the wanted size at once and once after the shell's answer", () => {
    meta(80, 24);
    feed.want({ cols: 142, rows: 48 });
    feed.snapshot("1", btoa(START));
    expect([model.cols, model.rows, screen()]).toEqual([142, 48, TEXT]);
    feed.resize({ cols: 142, rows: 48 });
    expect(feed.waiting).toBe(false);
    feed.data("2", btoa(REDRAW));
    expect([model.cols, model.rows, screen()]).toEqual([142, 48, TEXT]);
  });

  it("is not cleared when a starting shell prints it after the change", () => {
    meta(80, 24);
    feed.want({ cols: 142, rows: 48 });
    feed.snapshot("0", "");
    feed.data("1", btoa(START));
    feed.resize({ cols: 142, rows: 48 });
    expect(screen()).toBe(TEXT);
    expect(model.presentationSuppressed()).toBe(false);
  });

  it("stands once when it wraps after the change", () => {
    meta(80, 24);
    feed.want({ cols: 20, rows: 40 });
    feed.snapshot("1", btoa(START));
    feed.resize({ cols: 20, rows: 40 });
    feed.data("2", btoa(REDRAW));
    expect(screen().replaceAll("\n", "")).toBe(TEXT);
    // The next visit replays both, each at its own size.
    meta(20, 40, [[0, 80, 24], [START.length, 20, 40]]);
    feed.snapshot("2", btoa(START + REDRAW));
    expect(screen().replaceAll("\n", "")).toBe(TEXT);
  });

  it("goes back to the host's size when it is refused", () => {
    meta(80, 24);
    feed.want({ cols: 142, rows: 48 });
    feed.snapshot("1", btoa("text"));
    feed.unwant();
    expect([model.cols, model.rows, screen()]).toEqual([80, 24, "text"]);
  });

  it("replays what a program drew at the shell's own grid", () => {
    const frame = (n: number) => `+${"-".repeat(118)}+\r\n| frame ${n}`.padEnd(230, " ") + "|";
    let log = `${START}\x1b]133;C\x1b\\\r\n${frame(0)}`;
    for (let n = 1; n < 20; n += 1) log += `\x1b[1A\r\x1b[J${frame(n)}`;
    for (const end of ["", `\r\n${START}`]) {
      meta(120, 40);
      feed.want({ cols: 45, rows: 40 });
      feed.snapshot("1", btoa(log + end));
      expect([model.cols, model.rows]).toEqual([45, 40]);
      expect(model.readText(2000).match(/frame \d+/g)).toEqual(["frame 19"]);
      if (end) expect(screen().endsWith(TEXT)).toBe(true);
    }
  });

  it("shows an idle prompt at once when the shell's size changed before", () => {
    meta(150, 40, [[0, 80, 24], [START.length, 150, 40]]);
    feed.want({ cols: 45, rows: 40 });
    feed.snapshot("1", btoa(START + REDRAW));
    expect(screen()).toBe(TEXT);
    expect(model.presentationSuppressed()).toBe(false);
  });
});
