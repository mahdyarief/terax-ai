import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => {
  const invoke = vi.fn(async () => undefined);
  const listen = vi.fn(async () => () => {});
  const flags = { hydrated: true, terminalHost: true };
  return {
    invoke,
    listen,
    prefs: { ...flags },
    effects: [] as Array<() => undefined | (() => void)>,
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: harness.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: harness.listen }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (s: typeof harness.prefs) => unknown) =>
    select(harness.prefs),
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useRef: (initial: unknown) => ({ current: initial }),
    // renderToStaticMarkup never runs effects; run them here instead.
    useEffect: (effect: () => undefined | (() => void)) => {
      harness.effects.push(effect);
    },
  };
});

const { HostBridge } = await import("./HostBridge");

const flag = globalThis as { __TERAX_REMOTE__?: boolean };

function mount() {
  harness.effects = [];
  renderToStaticMarkup(createElement(HostBridge));
  for (const effect of harness.effects) effect();
}

describe("HostBridge", () => {
  beforeEach(() => {
    harness.invoke.mockClear();
    harness.listen.mockClear();
    harness.prefs = { hydrated: true, terminalHost: true };
  });

  afterEach(() => {
    delete flag.__TERAX_REMOTE__;
    vi.restoreAllMocks();
  });

  it("never applies the setting in the remote runtime", () => {
    flag.__TERAX_REMOTE__ = true;
    mount();
    expect(harness.invoke).not.toHaveBeenCalled();
    expect(harness.listen).not.toHaveBeenCalled();
  });

  it("applies the setting on the desktop", () => {
    mount();
    expect(harness.invoke).toHaveBeenCalledWith("host_set_enabled", {
      enabled: true,
    });
    expect(harness.listen).toHaveBeenCalledWith(
      "terax://host-fallback",
      expect.any(Function),
    );
  });
});
