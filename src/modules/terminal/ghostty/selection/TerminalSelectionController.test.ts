import { readFile } from "node:fs/promises";
import { TeraxGhostty } from "@terax/ghostty-core/adapted";
import { AdaptedGhosttyTerminalModel } from "@/modules/terminal/ghostty/AdaptedGhosttyTerminalModel";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GhosttyTerminalModelApi,
  TerminalBufferSelection,
} from "../GhosttyTerminalModel";
import {
  normalizeSelection,
  selectionContains,
  shouldStartTerminalSelection,
  TerminalSelectionController,
} from "./TerminalSelectionController";

describe("selection across renderer replacement", () => {
  it("adopts native selection immediately and reconciles pruning without clearing the model", () => {
    let tracked: TerminalBufferSelection | null = {
      anchor: { line: 4, column: 1 },
      focus: { line: 4, column: 5 },
      rectangular: false,
    };
    const model = {
      trackedSelection: () => tracked,
      selectionText: vi.fn(() => "hello"),
      setSelection: vi.fn(),
    } as unknown as GhosttyTerminalModelApi;
    const target = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLElement;
    const create = () =>
      new TerminalSelectionController({
        model,
        target,
        cellSize: () => ({ width: 8, height: 16 }),
        shouldIgnoreTarget: () => false,
        onChange: vi.fn(),
      });
    const original = create();
    original.dispose();
    const replacement = create();
    expect(replacement.text()).toBe("hello");
    expect(replacement.contains(4, 3)).toBe(true);
    tracked = null;
    expect(replacement.reconcile()).toBe(true);
    expect(replacement.text()).toBeNull();
    tracked = {
      anchor: { line: 0, column: 0 },
      focus: { line: 0, column: 2 },
      rectangular: false,
    };
    expect(replacement.reconcile()).toBe(true);
    expect(replacement.value).toEqual(tracked);
    replacement.dispose();
    expect(model.setSelection).not.toHaveBeenCalled();
  });
});

class RecordingWheelEvent extends Event {
  readonly deltaY: number;
  readonly deltaMode: number;

  constructor(type: string, init: WheelEventInit = {}) {
    super(type, init);
    this.deltaY = init.deltaY ?? 0;
    this.deltaMode = init.deltaMode ?? 0;
  }
}

describe("terminal touch input", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("scrolls a vertical swipe through the wheel path and selects nothing", () => {
    vi.stubGlobal("WheelEvent", RecordingWheelEvent);
    const fixture = dragFixture();
    // Canceled, so the emulated mousedown cannot blur the terminal input.
    expect(fixture.touch("pointerdown", 15, 100)).toBe(false);
    fixture.touch("pointermove", 15, 80);
    fixture.touch("pointermove", 15, 50);
    expect(fixture.wheelDeltas()).toEqual([20, 30]);
    expect(fixture.controller.value).toBeNull();
    fixture.touch("pointerup", 15, 50);
    expect(fixture.controller.value).toBeNull();
    expect(fixture.onTap).not.toHaveBeenCalled();
    fixture.controller.dispose();
  });

  it("a tap clicks a program that reads the mouse, and only then", () => {
    vi.stubGlobal(
      "MouseEvent",
      class extends Event {
        readonly clientX: number;
        readonly clientY: number;
        constructor(type: string, init: MouseEventInit = {}) {
          super(type, init);
          this.clientX = init.clientX ?? 0;
          this.clientY = init.clientY ?? 0;
        }
      },
    );
    const fixture = dragFixture();
    const clicks: string[] = [];
    for (const type of ["mousedown", "mouseup"])
      fixture.target.addEventListener(type, (event) => {
        const { clientX, clientY } = event as MouseEvent;
        clicks.push(`${type}@${clientX},${clientY}`);
      });
    fixture.touch("pointerdown", 40, 30);
    fixture.touch("pointerup", 40, 30);
    expect(clicks).toEqual([]);
    fixture.setMouseTracking(true);
    fixture.touch("pointerdown", 40, 30);
    fixture.touch("pointerup", 41, 31);
    expect(clicks).toEqual(["mousedown@41,31", "mouseup@41,31"]);
    expect(fixture.onTap).toHaveBeenCalledTimes(2);
    fixture.controller.dispose();
  });

  it("a still tap focuses the input so the soft keyboard opens", () => {
    const fixture = dragFixture();
    fixture.touch("pointerdown", 100, 100);
    expect(fixture.onTap).not.toHaveBeenCalled();
    fixture.touch("pointerup", 102, 101);
    expect(fixture.onTap).toHaveBeenCalledTimes(1);
    fixture.controller.dispose();
  });

  it("selects the word under a press that stays still for half a second", () => {
    vi.useFakeTimers();
    try {
      const fixture = dragFixture();
      fixture.touch("pointerdown", 35, 10);
      vi.advanceTimersByTime(499);
      expect(fixture.controller.value).toBeNull();
      vi.advanceTimersByTime(1);
      expect(fixture.controller.value).toEqual({
        anchor: { line: 0, column: 2 },
        focus: { line: 0, column: 6 },
        rectangular: false,
      });
      fixture.touch("pointermove", 45, 45);
      expect(fixture.controller.value?.focus.line).toBe(2);
      fixture.touch("pointerup", 45, 45);
      expect(fixture.controller.value).not.toBeNull();
      fixture.controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a tap clears the selection left by a previous drag", () => {
    const fixture = dragFixture();
    fixture.pointer("pointerdown", 10, 10);
    fixture.pointer("pointermove", 30, 40);
    fixture.pointer("pointerup", 30, 40);
    expect(fixture.controller.value).not.toBeNull();
    fixture.touch("pointerdown", 100, 100);
    fixture.touch("pointerup", 100, 100);
    expect(fixture.controller.value).toBeNull();
    fixture.controller.dispose();
  });
});

describe("terminal selection pointer ownership", () => {
  it("updates only selected rows without rebuilding native text or accumulating duplicate uploads", async () => {
    const bytes = await readFile(
      new URL(
        "../../../../../packages/ghostty-core/adapted/ghostty-vt.wasm",
        import.meta.url,
      ),
    );
    const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
    const model = new AdaptedGhosttyTerminalModel(core, {
      backend: "ghostty-webgpu",
      cols: 120,
      rows: 40,
    });
    try {
      model.write(new TextEncoder().encode("hello terminal"));
      model.consumeDamage();
      const revision = model.revision();
      const updates = model.diagnostics().renderStateUpdates;
      for (let column = 1; column < 12; column++)
        model.setSelection({
          anchor: { line: 0, column: 0 },
          focus: { line: 0, column },
          rectangular: false,
        });
      expect(model.consumeDamage()).toEqual({
        kind: "rows",
        ranges: [{ start: 0, end: 0 }],
      });
      expect(model.diagnostics().renderStateUpdates).toBe(updates);
      expect(model.revision()).toBe(revision);
      const selection = model.trackedSelection();
      if (!selection) throw new Error("Expected the tracked selection");
      expect(model.selectionText(selection)).toBe("hello termin");
      model.setSelection(null);
      expect(model.consumeDamage()).toEqual({
        kind: "rows",
        ranges: [{ start: 0, end: 0 }],
      });
      model.write(new TextEncoder().encode(" next"));
      expect(model.consumeDamage().kind).not.toBe("none");
      expect(model.renderCells().codepoint(0)).toBe(104);
    } finally {
      model.dispose();
    }
  });

  it("drags in both directions across real Ghostty render synchronization", async () => {
    const bytes = await readFile(
      new URL(
        "../../../../../packages/ghostty-core/adapted/ghostty-vt.wasm",
        import.meta.url,
      ),
    );
    const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
    const model = new AdaptedGhosttyTerminalModel(core, {
      backend: "ghostty-webgpu",
      cols: 80,
      rows: 24,
    });
    const fixture = dragFixture(model);
    try {
      model.write(new TextEncoder().encode("hello terminal"));
      fixture.pointer("pointerdown", 5);
      fixture.controller.reconcile();
      model.write(new TextEncoder().encode(" output"));
      fixture.controller.reconcile();
      fixture.pointer("pointermove", 45);
      fixture.controller.reconcile();
      fixture.pointer("pointerup", 45);
      expect(fixture.controller.text()).toBe("hello");
      fixture.pointer("pointerdown", 45);
      fixture.controller.reconcile();
      fixture.pointer("pointermove", 5);
      fixture.controller.reconcile();
      fixture.pointer("pointerup", 5);
      expect(fixture.controller.text()).toBe("hello");
      fixture.pointer("pointerdown", 5);
      fixture.controller.reconcile();
      fixture.pointer("pointerup", 45);
      expect(fixture.controller.text()).toBe("hello");
    } finally {
      fixture.controller.dispose();
      model.dispose();
    }
  });

  it("selects the text drawn under the pointer while the grid is shifted up, across real Ghostty rows", async () => {
    const bytes = await readFile(
      new URL(
        "../../../../../packages/ghostty-core/adapted/ghostty-vt.wasm",
        import.meta.url,
      ),
    );
    const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
    const model = new AdaptedGhosttyTerminalModel(core, {
      backend: "ghostty-webgpu",
      cols: 80,
      rows: 24,
    });
    // One row (20 px) of the grid is moved off the top of a shorter pane.
    const fixture = dragFixture(model, () => 20);
    try {
      model.write(new TextEncoder().encode("alpha\r\nbravo\r\ncharlie"));
      fixture.pointer("pointerdown", 5, 10);
      fixture.controller.reconcile();
      fixture.pointer("pointermove", 45, 10);
      fixture.controller.reconcile();
      fixture.pointer("pointerup", 45, 10);
      expect(fixture.controller.text()).toBe("bravo");
    } finally {
      fixture.controller.dispose();
      model.dispose();
    }
  });

  it("retains a single-click drag anchor through render frames without selecting a click", () => {
    const fixture = dragFixture();
    fixture.pointer("pointerdown", 15);
    fixture.controller.reconcile();
    expect(fixture.controller.value).toBeNull();
    expect(fixture.tracked()?.anchor.column).toBe(1);
    fixture.pointer("pointermove", 16);
    expect(fixture.controller.value).toBeNull();
    fixture.pointer("pointermove", 45);
    fixture.controller.reconcile();
    fixture.pointer("pointerup", 45);
    expect(fixture.controller.value).toEqual({
      anchor: { line: 0, column: 1 },
      focus: { line: 0, column: 4 },
      rectangular: false,
    });
    const changes = fixture.onChange.mock.calls.length;
    fixture.pointer("pointermove", 75);
    expect(fixture.onChange).toHaveBeenCalledTimes(changes);
    fixture.pointer("pointerdown", 25);
    fixture.controller.reconcile();
    fixture.pointer("pointerup", 25);
    expect(fixture.tracked()).toBeNull();
    fixture.controller.dispose();
  });

  it.each([false, true])(
    "treats a one-pixel move across a cell edge as a click (pointermove: %s)",
    (moved) => {
      const fixture = dragFixture();
      try {
        fixture.pointer("pointerdown", 19);
        if (moved) {
          fixture.pointer("pointermove", 20);
          expect(fixture.controller.value).toBeNull();
        }
        fixture.pointer("pointerup", 20);
        expect(fixture.controller.value).toBeNull();
        expect(fixture.tracked()).toBeNull();
      } finally {
        fixture.controller.dispose();
      }
    },
  );

  it("keeps an active drag precise when it returns near its starting point", () => {
    const fixture = dragFixture();
    try {
      fixture.pointer("pointerdown", 19);
      fixture.pointer("pointermove", 45);
      fixture.pointer("pointerup", 20);
      expect(fixture.controller.value?.focus.column).toBe(2);
    } finally {
      fixture.controller.dispose();
    }
  });

  it("selects words and lines using the native mouse click count", () => {
    const fixture = dragFixture();
    try {
      expect(fixture.pointer("pointerdown", 35)).toBe(true);
      expect(fixture.mouseDown(2, 35)).toBe(false);
      fixture.pointer("pointerup", 35);
      expect(fixture.controller.value?.anchor.column).toBe(2);
      expect(fixture.controller.value?.focus.column).toBe(6);

      fixture.pointer("pointerdown", 35);
      fixture.mouseDown(3, 35);
      fixture.pointer("pointerup", 35);
      expect(fixture.controller.value?.anchor.column).toBe(0);
      expect(fixture.controller.value?.focus.column).toBe(12);
    } finally {
      fixture.controller.dispose();
    }
  });

  it.each([0, 2])(
    "stops extending a drag when the primary button is no longer down (buttons: %s)",
    (buttons) => {
      const fixture = dragFixture();
      try {
        fixture.pointer("pointerdown", 15);
        fixture.pointer("pointermove", 45);
        expect(fixture.controller.value?.focus.column).toBe(4);

        fixture.setButtons(buttons);
        expect(fixture.pointer("pointermove", 75)).toBe(true);
        expect(fixture.hasCapture()).toBe(false);
        fixture.setButtons(1);
        fixture.pointer("pointermove", 85);
        expect(fixture.controller.value?.focus.column).toBe(4);
      } finally {
        fixture.controller.dispose();
      }
    },
  );

  it("keeps the pending anchor pinned across reflow and discards it on lost capture", () => {
    const fixture = dragFixture();
    fixture.pointer("pointerdown", 15);
    fixture.model.setSelection?.({
      anchor: { line: 1, column: 2 },
      focus: { line: 1, column: 2 },
      rectangular: false,
    });
    fixture.controller.reconcile();
    expect(fixture.controller.value).toBeNull();
    fixture.pointer("pointermove", 45);
    expect(fixture.controller.value?.anchor).toEqual({ line: 1, column: 2 });
    fixture.pointer("pointerup", 45);
    fixture.pointer("pointerdown", 15);
    fixture.pointer("lostpointercapture", 15);
    expect(fixture.tracked()).toBeNull();
    fixture.pointer("pointermove", 45);
    expect(fixture.controller.value).toBeNull();
    fixture.controller.dispose();
  });

  it("stops autoscrolling when the history boundary is reached", () => {
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const fixture = dragFixture();
    try {
      fixture.pointer("pointerdown", 15);
      fixture.pointer("pointermove", 45, -20);
      const tick = frame;
      frame = undefined;
      tick?.(16);
      expect(fixture.model.scrollBy).toHaveBeenCalledOnce();
      expect(frame).toBeUndefined();
    } finally {
      fixture.controller.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("does not schedule another scroll when scrollback prunes the selection", () => {
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const fixture = dragFixture();
    const scrollBy = vi.mocked(fixture.model.scrollBy);
    scrollBy.mockImplementation(() => {
      fixture.model.setSelection?.(null);
      return true;
    });
    try {
      fixture.pointer("pointerdown", 15);
      fixture.pointer("pointermove", 45, -20);
      expect(fixture.controller.value).not.toBeNull();
      const tick = frame;
      frame = undefined;
      tick?.(16);

      expect(scrollBy).toHaveBeenCalledOnce();
      expect(fixture.controller.value).toBeNull();
      expect(frame).toBeUndefined();
    } finally {
      fixture.controller.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("stops autoscrolling when the pane grows under a stationary pointer", () => {
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const fixture = dragFixture();
    try {
      fixture.setBottom(400);
      fixture.pointer("pointerdown", 15);
      fixture.pointer("pointermove", 45, 450);
      const tick = frame;
      expect(tick).toBeDefined();

      fixture.setBottom(480);
      frame = undefined;
      tick?.(16);

      expect(fixture.model.scrollBy).not.toHaveBeenCalled();
      expect(frame).toBeUndefined();
    } finally {
      fixture.controller.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("moves the same number of rows on 60 Hz and 144 Hz displays", () => {
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const scrollForOneSecond = (refreshRate: number) => {
      const fixture = dragFixture();
      const scrollBy = vi.mocked(fixture.model.scrollBy);
      scrollBy.mockReturnValue(true);
      try {
        fixture.pointer("pointerdown", 15);
        fixture.pointer("pointermove", 45, 540);
        for (let i = 0; i <= refreshRate; i++) {
          const tick = frame;
          frame = undefined;
          tick?.((i * 1000) / refreshRate);
        }
        return scrollBy.mock.calls.reduce((total, [rows]) => total + rows, 0);
      } finally {
        fixture.controller.dispose();
      }
    };
    try {
      const at60Hz = scrollForOneSecond(60);
      const at144Hz = scrollForOneSecond(144);
      expect(at60Hz).toBeGreaterThan(0);
      expect(at144Hz).toBeGreaterThan(0);
      expect(Math.abs(at60Hz - at144Hz)).toBeLessThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("selects the cell that is drawn under the pointer while the grid is shifted up", () => {
    // A pane shorter than its grid during a resize gesture shows the grid moved up by 40 px.
    let shift = 40;
    const fixture = dragFixture(undefined, () => shift);
    fixture.pointer("pointerdown", 15, 10);
    fixture.pointer("pointermove", 45, 50);
    fixture.pointer("pointerup", 45, 50);
    // 10 + 40 is in row 2, 50 + 40 in row 4 (rows are 20 px).
    expect(fixture.controller.value).toEqual({
      anchor: { line: 2, column: 1 },
      focus: { line: 4, column: 4 },
      rectangular: false,
    });
    fixture.pointer("pointerdown", 15, 10);
    fixture.pointer("pointerup", 15, 10);
    shift = 0;
    fixture.pointer("pointerdown", 15, 10);
    fixture.pointer("pointermove", 45, 50);
    fixture.pointer("pointerup", 45, 50);
    expect(fixture.controller.value?.anchor.line).toBe(0);
    expect(fixture.controller.value?.focus.line).toBe(2);
    fixture.controller.dispose();
  });

  it("does not capture a pointer already claimed by a resize separator", () => {
    expect(
      shouldStartTerminalSelection(
        {
          button: 0,
          defaultPrevented: true,
          shiftKey: false,
          target: null,
        },
        () => false,
        false,
      ),
    ).toBe(false);
  });

  it("keeps Shift selection available when an application tracks the mouse", () => {
    expect(
      shouldStartTerminalSelection(
        {
          button: 0,
          defaultPrevented: false,
          shiftKey: true,
          target: null,
        },
        () => false,
        true,
      ),
    ).toBe(true);
  });
});

function dragFixture(
  realModel?: GhosttyTerminalModelApi,
  gridShiftY?: () => number,
) {
  let tracked: TerminalBufferSelection | null = null;
  let mouseTracking = false;
  let capture: number | null = null;
  let bottom = 480;
  const target = Object.assign(new EventTarget(), {
    setPointerCapture: (id: number) => {
      capture = id;
    },
    hasPointerCapture: (id: number) => capture === id,
    releasePointerCapture: () => {
      capture = null;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom }),
  });
  const model =
    realModel ??
    ({
      cols: 80,
      rows: 24,
      modes: () => ({ mouseTracking }),
      trackedSelection: () => tracked,
      setSelection: (value: TerminalBufferSelection | null) => {
        tracked = value;
      },
      bufferLineAtViewportRow: (row: number) => row,
      wordRangeAt: () => ({ start: 2, end: 6 }),
      lineEndColumn: () => 12,
      scrollBy: vi.fn(() => false),
    } as unknown as GhosttyTerminalModelApi);
  const onChange = vi.fn();
  const onTap = vi.fn();
  const wheels: number[] = [];
  target.addEventListener("wheel", (event) => {
    wheels.push((event as WheelEvent).deltaY);
  });
  let buttons = 1;
  const controller = new TerminalSelectionController({
    model,
    target: target as unknown as HTMLElement,
    cellSize: () => ({ width: 10, height: 20 }),
    gridShiftY,
    shouldIgnoreTarget: () => false,
    onChange,
    onTap,
  });
  return {
    controller,
    model,
    onChange,
    onTap,
    target,
    setMouseTracking: (value: boolean) => {
      mouseTracking = value;
    },
    tracked: () => tracked,
    setBottom: (value: number) => {
      bottom = value;
    },
    pointer: (type: string, clientX: number, clientY = 10) =>
      target.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), {
          pointerId: 1,
          button: 0,
          buttons: type === "pointerup" ? 0 : buttons,
          pointerType: "mouse",
          detail: 0,
          shiftKey: false,
          altKey: false,
          clientX,
          clientY,
        }),
      ),
    touch: (type: string, clientX: number, clientY: number) =>
      target.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), {
          pointerId: 2,
          button: 0,
          buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
          pointerType: "touch",
          detail: 0,
          shiftKey: false,
          altKey: false,
          clientX,
          clientY,
        }),
      ),
    wheelDeltas: () => wheels,
    mouseDown: (detail: number, clientX: number) =>
      target.dispatchEvent(
        Object.assign(new Event("mousedown", { cancelable: true }), {
          button: 0,
          detail,
          clientX,
          clientY: 10,
        }),
      ),
    hasCapture: () => capture !== null,
    setButtons: (value: number) => {
      buttons = value;
    },
  };
}

describe("terminal selection geometry", () => {
  it("normalizes backward selections", () => {
    expect(
      normalizeSelection({
        anchor: { line: 8, column: 2 },
        focus: { line: 3, column: 7 },
        rectangular: false,
      }),
    ).toEqual({
      start: { line: 3, column: 7 },
      end: { line: 8, column: 2 },
      left: 2,
      right: 7,
    });
  });

  it("matches linear selections across row boundaries", () => {
    const selection: TerminalBufferSelection = {
      anchor: { line: 3, column: 7 },
      focus: { line: 5, column: 2 },
      rectangular: false,
    };
    expect(selectionContains(selection, { line: 3, column: 6 })).toBe(false);
    expect(selectionContains(selection, { line: 3, column: 7 })).toBe(true);
    expect(selectionContains(selection, { line: 4, column: 0 })).toBe(true);
    expect(selectionContains(selection, { line: 5, column: 2 })).toBe(true);
    expect(selectionContains(selection, { line: 5, column: 3 })).toBe(false);
  });

  it("matches rectangular selections in either drag direction", () => {
    const selection: TerminalBufferSelection = {
      anchor: { line: 5, column: 8 },
      focus: { line: 2, column: 3 },
      rectangular: true,
    };
    expect(selectionContains(selection, { line: 2, column: 3 })).toBe(true);
    expect(selectionContains(selection, { line: 4, column: 6 })).toBe(true);
    expect(selectionContains(selection, { line: 5, column: 9 })).toBe(false);
    expect(selectionContains(selection, { line: 1, column: 6 })).toBe(false);
  });
});
