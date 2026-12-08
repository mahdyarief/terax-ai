import { describe, expect, it } from "vitest";
import { answerClaims, checkStoredTab, type TabChannel } from "./tabIdentity";

/** Channels joined like BroadcastChannel: a message reaches every other one. */
function bus() {
  const members: TabChannel[] = [];
  return () => {
    const channel: TabChannel = {
      onmessage: null,
      postMessage(message) {
        for (const other of members) {
          if (other === channel) continue;
          const event = new MessageEvent("message", { data: message });
          queueMicrotask(() => other.onmessage?.(event));
        }
      },
    };
    members.push(channel);
    return channel;
  };
}

describe("checkStoredTab", () => {
  it("keeps the stored id when no open page holds it (a reload)", async () => {
    const join = bus();
    await expect(checkStoredTab("0000000a", join(), 5)).resolves.toBe(
      "0000000a",
    );
  });

  it("drops the stored id when another open page holds it (a duplicate)", async () => {
    const join = bus();
    answerClaims(join(), "0000000a");
    await expect(checkStoredTab("0000000a", join(), 1000)).resolves.toBeNull();
  });

  it("keeps it when the open page holds a different id", async () => {
    const join = bus();
    answerClaims(join(), "0000000b");
    await expect(checkStoredTab("0000000a", join(), 5)).resolves.toBe(
      "0000000a",
    );
  });

  it("uses the stored id as is without BroadcastChannel, and skips a new tab", async () => {
    await expect(checkStoredTab("0000000a", null)).resolves.toBe("0000000a");
    const join = bus();
    answerClaims(join(), "0000000a");
    await expect(checkStoredTab(null, join())).resolves.toBeNull();
  });
});
