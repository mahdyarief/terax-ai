// The CLI agents the launcher offers (Settings > CLI Agents). Kept in this
// origin's localStorage like dyPrefs: the Rust Settings struct has only
// `agentLaunchCommands`, and adding the profile model there would change the
// generated bindings.
import { createRoot, createSignal } from "solid-js";
import {
  DEFAULT_AGENT_LAUNCH_COMMANDS,
  type AgentLaunchCommands,
} from "./launcher";
import {
  type AgentSettings,
  DEFAULT_AGENT_SETTINGS,
  normalizeAgentSettings,
} from "./profiles";

export const AGENT_SETTINGS_KEY = "terax.dy.agents";

function parse(raw: string | null): AgentSettings | null {
  if (!raw) return null;
  try {
    return normalizeAgentSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

function stored(): AgentSettings | null {
  try {
    return parse(localStorage.getItem(AGENT_SETTINGS_KEY));
  } catch {
    return null;
  }
}

const [settings, setSettings] = createRoot(() =>
  createSignal<AgentSettings>(stored() ?? DEFAULT_AGENT_SETTINGS),
);
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === AGENT_SETTINGS_KEY)
      setSettings(parse(event.newValue) ?? DEFAULT_AGENT_SETTINGS);
  });
}

export const agentSettings = settings;

export function saveAgentSettings(next: AgentSettings): void {
  setSettings(next);
  try {
    localStorage.setItem(AGENT_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Without storage the change lasts until the window closes.
  }
}

/** Carries commands edited in the older launcher into the profiles once, the
 * first time nothing is stored yet. `gemini` is skipped: that slot now
 * starts Antigravity (`agy`), not the Gemini CLI. */
export function seedAgentSettings(commands: AgentLaunchCommands | undefined) {
  if (!commands || stored()) return;
  const overrides: AgentSettings["overrides"] = {};
  for (const id of ["claude", "codex", "pi", "opencode", "grok"] as const) {
    const command = commands[id];
    if (command && command !== DEFAULT_AGENT_LAUNCH_COMMANDS[id])
      overrides[id] = { command };
  }
  if (Object.keys(overrides).length)
    saveAgentSettings({ ...DEFAULT_AGENT_SETTINGS, overrides });
}
