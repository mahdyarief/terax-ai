import type { RemoteContext } from "@/core/remoteWorkspace";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  remote: true,
  context: null as RemoteContext | null,
  workspace: { value: undefined as unknown },
  invoke: vi.fn(),
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: harness.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: harness.listen }));
vi.mock("@/core/remoteWorkspace", () => ({
  isRemoteWorkspace: () => harness.remote,
  hasFullAccess: () =>
    harness.context?.grant.input === true &&
    harness.context?.grant.tabs === true &&
    harness.context?.grant.app === true,
  getRemoteContext: () => harness.context,
}));
vi.mock("@/core/state", () => ({ useTopic: () => harness.workspace }));
vi.mock("@/ui/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { RemoteSection } from "../RemoteSection";

type Device = {
  id: string;
  name: string;
  lastSeen: number;
  grant: { input: boolean; tabs: boolean; app: boolean };
  grantEpoch: number;
  spaceIds: string[];
};

const device = (overrides: Partial<Device> = {}): Device => ({
  id: "def456",
  name: "Laptop",
  lastSeen: 1_700_000_000,
  grant: { input: true, tabs: true, app: false },
  grantEpoch: 4,
  spaceIds: ["a"],
  ...overrides,
});

const fullAccess = (): RemoteContext => ({
  session: { id: "sess", label: "remote-abc123", headless: false },
  grant: { input: true, tabs: true, app: true },
  documentNonce: "n",
});

let inventory: Device[] = [];
let inventoryCalls = 0;
let running = true;
let refuseUpdate: unknown = null;

function installInvoke() {
  harness.invoke.mockImplementation(
    async (cmd: string, args?: Record<string, unknown>) => {
      switch (cmd) {
        case "remote_access_status":
          return {
            running,
            viewers: 0,
            https: true,
            bind: "tailscale",
            port: 8443,
            urls: ["http://192.168.1.2:8443"],
          };
        case "remote_devices_list":
          return [];
        case "remote_devices_inventory":
          inventoryCalls += 1;
          return inventory;
        case "remote_audit_log":
          return [];
        case "remote_pairing_start":
          return { url: "http://x#pair=abc", code: "abc", expiresInSec: 600 };
        case "remote_device_update":
          if (refuseUpdate) throw refuseUpdate;
          return null;
        case "remote_device_set_spaces":
          return {
            id: args?.id,
            grantEpoch: Number(args?.expectedEpoch) + 1,
            spaceIds: args?.spaceIds,
          };
        case "remote_device_revoke":
          return null;
        default:
          return null;
      }
    },
  );
}

beforeEach(() => {
  harness.remote = true;
  harness.context = fullAccess();
  harness.workspace.value = undefined;
  harness.invoke.mockReset();
  harness.listen.mockClear();
  inventory = [];
  inventoryCalls = 0;
  running = true;
  refuseUpdate = null;
  localStorage.clear();
  localStorage.setItem(
    "terax.remoteAccess.last",
    JSON.stringify({
      bind: "tailscale",
      port: 8443,
      allowPlainLan: false,
      https: true,
    }),
  );
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  installInvoke();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("RemoteSection in a browser", () => {
  it("lets a full-access browser change a grant, a Space and delete another device", async () => {
    harness.workspace.value = {
      spaces: [
        { id: "a", name: "Alpha" },
        { id: "b", name: "Beta" },
      ],
    };
    inventory = [
      device({
        id: "abc123",
        name: "This browser",
        grant: { input: true, tabs: true, app: true },
      }),
      device(),
    ];
    const view = render(() => <RemoteSection />);
    const app = await view.findByRole("checkbox", { name: "Laptop app" });
    expect((app as HTMLInputElement).checked).toBe(false);

    fireEvent.change(app, { target: { checked: true } });
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith("remote_device_update", {
        id: "def456",
        expectedEpoch: 4,
        grant: { input: true, tabs: true, app: true },
      }),
    );

    const beta = await view.findByRole("checkbox", {
      name: "Laptop space Beta",
    });
    fireEvent.change(beta, { target: { checked: true } });
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith("remote_device_set_spaces", {
        id: "def456",
        expectedEpoch: 4,
        spaceIds: ["a", "b"],
      }),
    );

    fireEvent.click(view.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith("remote_device_revoke", {
        id: "def456",
      }),
    );
  });

  it("shows its own row as This device with no controls", async () => {
    inventory = [
      device({
        id: "abc123",
        name: "This browser",
        grant: { input: true, tabs: true, app: true },
      }),
      device(),
    ];
    const view = render(() => <RemoteSection />);
    await view.findByRole("checkbox", { name: "Laptop app" });
    const own = view.getByText("This device").closest("li");
    expect(own).toBeTruthy();
    expect(own?.querySelectorAll("input, button")).toHaveLength(0);
    expect(view.queryByRole("checkbox", { name: /This browser/ })).toBeNull();
    expect(view.queryAllByRole("button", { name: "Revoke" })).toHaveLength(1);
  });

  it("keeps the read-only list without full access and says what is needed", async () => {
    harness.context = {
      ...fullAccess(),
      grant: { input: false, tabs: true, app: true },
    };
    harness.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "remote_devices_list") {
        return [
          {
            id: "def456",
            name: "Phone",
            createdAt: 1_700_000_000,
            lastSeen: 1_700_000_000,
            grant: { input: true, tabs: false, app: false },
          },
        ];
      }
      if (cmd === "remote_audit_log") return [];
      return { running, viewers: 0, https: true, urls: [] };
    });
    const view = render(() => <RemoteSection />);
    expect(await view.findByText("Phone")).toBeTruthy();
    expect(view.getByText("Changing devices needs full access.")).toBeTruthy();
    expect(view.queryByRole("checkbox", { name: "Laptop app" })).toBeNull();
    expect(
      (view.getByRole("switch", { name: "Phone Type" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect(
      (view.getByRole("switch", { name: "Phone Tabs" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    const deleteButton = view.getByRole("button", { name: "Delete" });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true);
    expect(harness.invoke).not.toHaveBeenCalledWith("remote_devices_inventory");
  });

  it("keeps listener controls disabled with the headless line and keeps pairing", async () => {
    harness.context = {
      ...fullAccess(),
      session: { id: "sess", label: "remote-abc123", headless: true },
    };
    const view = render(() => <RemoteSection />);
    expect(await view.findByText("Remote access is on")).toBeTruthy();
    expect(
      (view.getByRole("switch", { name: "Remote access" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect((view.getByLabelText("Port") as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(
      (view.getByRole("switch", { name: "Use HTTPS" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect(view.queryByRole("button", { name: "Bind" })).toBeNull();
    expect(
      view.getByText("Set by the options Terax was started with."),
    ).toBeTruthy();
    const pair = view.getByRole("button", { name: "Pair a device" });
    expect((pair as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(pair);
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith(
        "remote_pairing_start",
        undefined,
        undefined,
      ),
    );
    expect(await view.findByText("abc")).toBeTruthy();
    cleanup();

    harness.context = {
      ...fullAccess(),
      session: { id: "sess", label: "remote-abc123", headless: false },
    };
    const desktop = render(() => <RemoteSection />);
    expect(
      await desktop.findByText("Change this in the Terax window."),
    ).toBeTruthy();
    expect(
      (
        desktop.getByRole("switch", {
          name: "Remote access",
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
  });

  it("a desktop App switch turns on Type and Tabs and Type off turns App off", async () => {
    harness.remote = false;
    harness.context = null;
    const target = device({
      grant: { input: false, tabs: false, app: false },
    });
    harness.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "remote_access_status") {
        return {
          running,
          viewers: 0,
          https: true,
          bind: "tailscale",
          port: 8443,
          urls: ["http://192.168.1.2:8443"],
        };
      }
      if (cmd === "remote_devices_list") return [target];
      if (cmd === "remote_audit_log") return [];
      if (cmd === "remote_device_update") return null;
      return null;
    });
    const view = render(() => <RemoteSection />);
    const app = await view.findByRole("switch", { name: "Laptop App" });
    expect(
      view.getByText(
        "App gives full control of this computer: it turns on Type and Tabs too.",
      ),
    ).toBeTruthy();
    fireEvent.change(app, { target: { checked: true } });
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith(
        "remote_device_update",
        {
          id: "def456",
          grant: { input: true, tabs: true, app: true },
        },
        undefined,
      ),
    );

    harness.invoke.mockClear();
    cleanup();
    target.grant = { input: true, tabs: true, app: true };
    const typed = render(() => <RemoteSection />);
    const type = await typed.findByRole("switch", { name: "Laptop Type" });
    fireEvent.change(type, { target: { checked: false } });
    await vi.waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith(
        "remote_device_update",
        {
          id: "def456",
          grant: { input: false, tabs: true, app: false },
        },
        undefined,
      ),
    );
  });

  it("shows the host's error and reloads the list when a change is refused", async () => {
    inventory = [device()];
    refuseUpdate = new Error("device changed elsewhere");
    const view = render(() => <RemoteSection />);
    const app = await view.findByRole("checkbox", { name: "Laptop app" });
    expect(inventoryCalls).toBe(1);
    fireEvent.change(app, { target: { checked: true } });
    expect(await view.findByText("device changed elsewhere")).toBeTruthy();
    await vi.waitFor(() => expect(inventoryCalls).toBe(2));
  });
});
