// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  BUILTIN_AGENTS,
  canAddCustomAgent,
  DEFAULT_AGENT_SETTINGS,
  enabledAgentProfiles,
  listAgentProfiles,
  normalizeAgentSettings,
  projectAgentProfile,
  resolveAgentProfiles,
  updateAgent,
} from "../../lib/profiles";

describe("agent profiles", () => {
  it("ships the six built-ins and projects them frozen", () => {
    const profiles = listAgentProfiles();
    expect(profiles.map((p) => p.id)).toEqual([
      "claude",
      "codex",
      "gemini",
      "pi",
      "opencode",
      "grok",
    ]);
    // Antigravity projects to the legacy `gemini` launcher id.
    expect(profiles[2]).toMatchObject({
      id: "gemini",
      command: "agy",
      icon: "antigravity",
      integration: null,
    });
    expect(Object.isFrozen(profiles)).toBe(true);
    expect(Object.isFrozen(profiles[0])).toBe(true);
    expect(BUILTIN_AGENTS.map((b) => b.id)).toContain("antigravity");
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
    const profiles = resolveAgentProfiles(settings);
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

  it("carries legacy launch commands over, including the gemini swap", () => {
    const settings = normalizeAgentSettings(undefined, {
      claude: "my-claude",
      gemini: "my-gemini",
      codex: "codex",
    });
    expect(settings.overrides.claude?.command).toBe("my-claude");
    expect(settings.overrides.codex).toBeUndefined();
    expect(settings.custom).toEqual([
      expect.objectContaining({
        id: "custom-gemini0",
        label: "Gemini",
        command: "my-gemini",
        integration: "gemini",
      }),
    ]);
    const projected =
      settings.custom.map((c) => projectAgentProfile(c))[0];
    expect(projected.id).toBe("custom-gemini0");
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
