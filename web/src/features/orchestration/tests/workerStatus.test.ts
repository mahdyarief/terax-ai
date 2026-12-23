import { expect, it } from "vitest";
import type { TaskItem } from "../WorkerPanel";
import { workerStatus } from "../workerStatus";

it("keeps a question until its task is closed, as Tasks does", () => {
	const task = (status: TaskItem["status"], runs = ["a"]): TaskItem[] => [
		{ id: 1, title: "t", revision: 1, status, runs },
	];
	const run = { runId: "a", status: "question" };
	expect(workerStatus(run)).toBe("question");
	expect(workerStatus(run, task("needs_you"))).toBe("question");
	expect(workerStatus(run, task("done", ["b"]))).toBe("question");
	expect(workerStatus(run, task("done"))).toBe("reported");
	expect(workerStatus(run, task("canceled"))).toBe("reported");
	expect(workerStatus({ runId: "a", status: "running" }, task("done"))).toBe(
		"running",
	);
});
