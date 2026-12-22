// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  BUILTIN_AGENTS,
  canAddCustomAgent,
  DEFAULT_AGENT_SETTINGS as EMPTY_SETTINGS,
  enabledAgentProfiles,
  normalizeAgentSettings,
  resolveAgentProfiles,
  updateAgent,
} from "../../lib/profiles";
import { hostBuiltins } from "../hostAgents";

const DEFAULT_AGENT_SETTINGS = { ...EMPTY_SETTINGS, builtins: hostBuiltins };

describe("agent profiles", () => {
  it("shows every agent the host ships, by name", () => {
    expect(BUILTIN_AGENTS.map((b) => b.id)).toEqual(
      hostBuiltins.map((b) => b.id),
    );
    const profiles = resolveAgentProfiles(DEFAULT_AGENT_SETTINGS);
    expect(profiles[2]).toMatchObject({
      label: "Antigravity",
      command: "agy",
      brief: { kind: "flag", flag: "--prompt-interactive" },
      modelFlag: "--model",
    });
  });

  it("keeps only real changes to how a task is given", () => {
    const manual = updateAgent(DEFAULT_AGENT_SETTINGS, "claude", {
      brief: { kind: "manual" },
      modelFlag: null,
    });
    expect(manual.overrides.claude).toEqual({
      brief: { kind: "manual" },
      modelFlag: null,
    });
    const profile = resolveAgentProfiles(manual)[0];
    expect([profile.brief.kind, profile.modelFlag]).toEqual(["manual", null]);
    const back = updateAgent(manual, "claude", {
      brief: { kind: "argument" },
      modelFlag: "--model",
    });
    expect(back.overrides.claude).toBeUndefined();
  });

  it("round-trips unknown saved values by dropping malformed entries", () => {
    const settings = normalizeAgentSettings({
      overrides: {
        claude: { label: "  My Claude  ", command: "claude --x" },
        bogus: { label: "Nope" },
      },
      custom: [
        { id: "custom-ab12", label: "Mine", command: "mine", enabled: false },
        { id: "custom-ab12", label: "Dupe", command: "mine2" },
        { id: "bad id", label: "Bad", command: "bad" },
      ],
      order: ["custom-ab12", "claude", "claude", "unknown"],
    });
    const profiles = resolveAgentProfiles({
      ...settings,
      builtins: hostBuiltins,
    });
    expect(profiles[0].id).toBe("custom-ab12");
    expect(profiles.find((p) => p.id === "claude")?.label).toBe("My Claude");
    expect(settings.custom).toHaveLength(1);
    expect(settings.order).toEqual(["custom-ab12", "claude"]);
    expect(enabledAgentProfiles(settings).map((p) => p.id)).not.toContain(
      "custom-ab12",
    );
  });

  it("caps custom agents at 32 and labels at 40 chars", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `custom-${String(i).padStart(4, "0")}`,
      label: "L",
      command: "c",
    }));
    const settings = normalizeAgentSettings({ custom: many });
    expect(settings.custom).toHaveLength(32);
    expect(canAddCustomAgent(settings)).toBe(false);
    const long = normalizeAgentSettings({
      custom: [{ id: "custom-zzzz", label: "x".repeat(41), command: "c" }],
    });
    expect(long.custom).toHaveLength(0);
  });

  it("resets a built-in override when edited back to the default", () => {
    const changed = updateAgent(DEFAULT_AGENT_SETTINGS, "claude", {
      label: "Renamed",
    });
    expect(changed.overrides.claude?.label).toBe("Renamed");
    const reset = updateAgent(changed, "claude", { label: "Claude" });
    expect(reset.overrides.claude).toBeUndefined();
  });
});
