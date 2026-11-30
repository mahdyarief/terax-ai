You are working on Terax (`/home/dy/code/terax-ai`, branch `dydev`) on the host `aspirexc`. Read `TERAX.md`, then carry out the whole plan, M1 to M9 in order:

`docs/superpowers/plans/2026-11-30-monitor-mode-improvements/plan.md`

Read "Before starting" in the plan first: do not begin while the reload plan's agent still has uncommitted changes in `web_remote/` (check `git status`), and the "monitor groups tabs by space" change must already be committed.

All rules in `docs/superpowers/plans/2026-11-30-web-app-reload-keeps-terminals/agent-prompt.md` ("Rules") apply here too: never restart, stop or signal `terax-remote` while working; live checks on Terax Dev (port 7690); one deploy at the very end, with the restart handed to the user; `trail ask` before exploring and `trail check` before each commit; one commit per step with its test; no push unless asked. Reply to the user in Indonesian; code, comments, commits and docs in English. Report after M4 and at the end.
