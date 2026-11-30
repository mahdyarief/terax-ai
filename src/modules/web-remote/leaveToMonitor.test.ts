import { describe, expect, it, vi } from "vitest";
import {
  leaveToMonitor,
  MONITOR_URL,
  setLeaveToMonitorHandler,
} from "./leaveToMonitor";

describe("leaveToMonitor", () => {
  it("opens the monitor once the app is ready to leave", async () => {
    const navigate = vi.fn();
    const stop = setLeaveToMonitorHandler(async () => true);
    await expect(leaveToMonitor(navigate)).resolves.toBe(true);
    expect(navigate).toHaveBeenCalledWith(MONITOR_URL);
    stop();
  });

  it("stays when the app is not ready, or the handoff fails", async () => {
    const navigate = vi.fn();
    let stop = setLeaveToMonitorHandler(async () => false);
    await expect(leaveToMonitor(navigate)).resolves.toBe(false);
    stop();
    stop = setLeaveToMonitorHandler(async () => {
      throw new Error("main did not answer");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(leaveToMonitor(navigate)).resolves.toBe(false);
    stop();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("ignores a second click while the first is moving tabs", async () => {
    const navigate = vi.fn();
    let finish!: (ready: boolean) => void;
    const stop = setLeaveToMonitorHandler(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    const first = leaveToMonitor(navigate);
    await expect(leaveToMonitor(navigate)).resolves.toBe(false);
    finish(true);
    await first;
    expect(navigate).toHaveBeenCalledTimes(1);
    stop();
  });

  it("goes straight there when nothing is registered", async () => {
    const navigate = vi.fn();
    await leaveToMonitor(navigate);
    expect(navigate).toHaveBeenCalledWith(MONITOR_URL);
  });
});
