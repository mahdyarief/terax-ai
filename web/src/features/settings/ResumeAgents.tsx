import { ToggleRow } from "./preferences/controls";

export function ResumeAgents() {
  return (
    <ToggleRow
      label="Resume agents after a restart"
      description="A pane whose agent was running reopens that conversation (claude --resume, codex resume) when Terax starts again. The session id is kept on the tab, not sent anywhere."
      field="terminalResumeAgents"
    />
  );
}
