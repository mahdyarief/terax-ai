import { agentSettings } from "./agentStore";

const LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
  pi: "Pi",
  opencode: "OpenCode",
  grok: "Grok",
  freebuff: "Freebuff",
  openclaude: "OpenClaude",
  commandcode: "CommandCode",
};

export function displayAgent(agent: string): string {
  if (!agent) return "Agent";
  const custom = agentSettings().custom.find((a) => a.id === agent);
  if (custom) return custom.label;
  // A removed agent: its id means nothing to a person.
  if (agent.startsWith("custom-")) return "Agent";
  return (
    LABELS[agent.toLowerCase()] ??
    agent.charAt(0).toUpperCase() + agent.slice(1)
  );
}
