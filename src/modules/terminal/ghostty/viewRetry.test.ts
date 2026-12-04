import { describe, expect, it } from "vitest";
import { afterStartFailure, shellToView } from "./viewRetry";

describe("a pane that shows a running shell", () => {
  it("retry_views_the_running_shell_instead_of_opening_a_new_one", () => {
    expect(
      shellToView({ ptyId: 21, shellExited: false, viewPtyId: null }),
    ).toBe(21);
    // Its start failed before it attached: the shell it was to view.
    expect(
      shellToView({ ptyId: null, shellExited: false, viewPtyId: 21 }),
    ).toBe(21);
  });

  it("retry_opens_a_new_shell_only_when_the_old_one_is_gone", () => {
    expect(
      shellToView({ ptyId: null, shellExited: true, viewPtyId: null }),
    ).toBeNull();
    expect(
      shellToView({ ptyId: null, shellExited: false, viewPtyId: null }),
    ).toBeNull();
  });

  it("a_failed_view_is_tried_again_by_itself_before_any_error_shows", () => {
    expect(afterStartFailure({ viewPtyId: 21, retries: 0 })).toEqual({
      kind: "retry",
      delayMs: 1000,
    });
    expect(afterStartFailure({ viewPtyId: 21, retries: 3 })).toEqual({
      kind: "retry",
      delayMs: 8000,
    });
    expect(afterStartFailure({ viewPtyId: 21, retries: 99 }).kind).toBe(
      "show-error",
    );
    // A new shell that failed to open is not retried behind the user's back.
    expect(afterStartFailure({ viewPtyId: null, retries: 0 }).kind).toBe(
      "show-error",
    );
  });
});
