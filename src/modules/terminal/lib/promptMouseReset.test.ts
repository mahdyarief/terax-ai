import { describe, expect, it } from "vitest";

import { MOUSE_TRACKING_OFF, mouseLeftOnAtPrompt } from "./promptMouseReset";

const atPrompt = {
  commandRunning: false,
  commandTracked: true,
  mouseTracking: true,
};

describe("mouseLeftOnAtPrompt", () => {
  it("is true when tracking survived into a prompt that reports command start", () => {
    expect(mouseLeftOnAtPrompt(atPrompt)).toBe(true);
  });

  it("leaves a running command's mouse alone", () => {
    expect(mouseLeftOnAtPrompt({ ...atPrompt, commandRunning: true })).toBe(
      false,
    );
  });

  it("leaves the modes alone when the shell cannot report a command start", () => {
    expect(mouseLeftOnAtPrompt({ ...atPrompt, commandTracked: false })).toBe(
      false,
    );
  });

  it("does nothing when tracking is already off", () => {
    expect(mouseLeftOnAtPrompt({ ...atPrompt, mouseTracking: false })).toBe(
      false,
    );
  });
});

describe("MOUSE_TRACKING_OFF", () => {
  it("resets the any-motion mode and the SGR encoding a crashed TUI leaves on", () => {
    const text = new TextDecoder().decode(MOUSE_TRACKING_OFF);
    for (const mode of [9, 1000, 1002, 1003, 1005, 1006, 1015])
      expect(text).toContain(`\x1b[?${mode}l`);
  });
});
