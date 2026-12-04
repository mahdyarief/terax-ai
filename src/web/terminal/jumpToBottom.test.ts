import { describe, expect, it } from "vitest";
import { isAwayFromBottom } from "./RemoteTerminal";

describe("isAwayFromBottom", () => {
  it("is false at the bottom and within a few pixels of it", () => {
    expect(
      isAwayFromBottom({
        scrollTop: 600,
        clientHeight: 400,
        scrollHeight: 1000,
      }),
    ).toBe(false);
    expect(
      isAwayFromBottom({
        scrollTop: 595,
        clientHeight: 400,
        scrollHeight: 1000,
      }),
    ).toBe(false);
  });

  it("is true once the newest lines are scrolled out of view", () => {
    expect(
      isAwayFromBottom({ scrollTop: 0, clientHeight: 400, scrollHeight: 1000 }),
    ).toBe(true);
  });

  it("is false when everything fits", () => {
    expect(
      isAwayFromBottom({ scrollTop: 0, clientHeight: 400, scrollHeight: 400 }),
    ).toBe(false);
  });
});
