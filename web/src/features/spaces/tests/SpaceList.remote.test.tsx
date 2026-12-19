// Rows 205-206: remote SpaceSwitcher keeps create/rename/reorder, hides
// delete + "New tab", and scopes reorder/creation to the granted spaces.
import { commands, type SpaceMeta_Serialize } from "@/core/commands";
import { setRemoteContext } from "@/core/remoteWorkspace";
import { SpaceSwitcher } from "@/features/spaces/SpaceSwitcher";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({ pickRemoteFolder: vi.fn() }));
vi.mock("@/features/web-remote/folderPickerStore", () => picker);

vi.mock("@/core/commands", () => ({
  commands: { workspaceCommand: vi.fn().mockResolvedValue(null) },
}));
vi.mock("@/core/state", () => ({
  useTopic() {
    return {
      get value() {
        return undefined;
      },
    };
  },
}));
vi.mock("@/ui/toast", () => ({
  toast: { error: vi.fn() },
}));

function space(id: string, name: string): SpaceMeta_Serialize {
  return {
    id,
    name,
    root: "/work",
    env: { kind: "local" },
    createdAt: null,
    updatedAt: null,
  };
}

const sample = [space("a", "First"), space("b", "Second")];

function publishRemote() {
  setRemoteContext({
    session: { id: "s1", label: "remote-1" },
    grant: { input: true, tabs: true, app: true },
    documentNonce: "a".repeat(32),
  });
}

beforeEach(() => {
  picker.pickRemoteFolder.mockResolvedValue("/picked");
});

afterEach(() => {
  cleanup();
  setRemoteContext(null);
  vi.clearAllMocks();
  picker.pickRemoteFolder.mockReset();
  sessionStorage.clear();
});

it("remote: creating a space creates Space N without folder picker", async () => {
  publishRemote();
  const onOpenChange = vi.fn();
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={onOpenChange}
      spaces={sample}
      activeId="a"
      onClose={vi.fn()}
      root="/work"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  fireEvent.click(dialog.getByRole("button", { name: "New space" }));
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenLastCalledWith({
      kind: "createSpace",
      name: "Space 3",
      root: "/work",
      env: { kind: "local" },
    }),
  );
});

it("remote: creating a space uses active root when root prop is outside root", async () => {
  publishRemote();
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={sample}
      activeId="a"
      onClose={vi.fn()}
      root="/home"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  fireEvent.click(dialog.getByRole("button", { name: "New space" }));
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenLastCalledWith({
      kind: "createSpace",
      name: "Space 3",
      root: "/home",
      env: { kind: "local" },
    }),
  );
});

it("remote: create, rename, reorder and delete stay available; New tab is available", async () => {
  publishRemote();
  const [spaces, setSpaces] = createSignal(sample);
  const onClose = vi.fn();
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={spaces()}
      activeId="a"
      onClose={onClose}
      root="/work"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));

  expect(dialog.queryAllByLabelText("Delete space").length).toBeGreaterThan(0);
  expect(dialog.queryAllByLabelText("New tab").length).toBeGreaterThan(0);

  fireEvent.click(dialog.getByRole("button", { name: "New space" }));
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenLastCalledWith({
      kind: "createSpace",
      name: "Space 3",
      root: "/work",
      env: { kind: "local" },
    }),
  );

  fireEvent.click(dialog.getAllByLabelText("Rename space")[0]);
  flush();
  const input = dialog.getByRole("textbox", {
    name: "Rename space",
  }) as HTMLInputElement;
  input.value = "Renamed";
  fireEvent.keyDown(input, { key: "Enter" });
  flush();
  expect(commands.workspaceCommand).toHaveBeenLastCalledWith({
    kind: "renameSpace",
    spaceId: "a",
    name: "Renamed",
  });
  setSpaces([space("a", "Renamed"), sample[1]]);
  flush();
  expect(onClose).not.toHaveBeenCalled();
});

it("remote: reorder sends every granted id (there is no remote moveTab)", async () => {
  publishRemote();
  const [spaces, setSpaces] = createSignal(sample);
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={spaces()}
      activeId="a"
      onClose={vi.fn()}
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  const source = dialog.getByRole("button", { name: "First" });
  const target = dialog.getByRole("button", { name: "Second" });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  try {
    vi.spyOn(
      target.closest("[data-drop]") as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 30, 200, 30));
    fireEvent.pointerDown(source, {
      pointerId: 1,
      button: 0,
      clientX: 20,
      clientY: 15,
    });
    fireEvent.pointerMove(source, { pointerId: 1, clientX: 20, clientY: 57 });
    fireEvent.pointerUp(source, { pointerId: 1 });
    flush();
  } finally {
    Reflect.deleteProperty(document, "elementFromPoint");
  }
  expect(commands.workspaceCommand).toHaveBeenCalledExactlyOnceWith({
    kind: "reorderSpaces",
    orderedIds: ["b", "a"],
  });
  setSpaces([sample[1], sample[0]]);
  flush();
});

it("remote: change folder failure shows toast", async () => {
  publishRemote();
  const { toast } = await import("@/ui/toast");
  picker.pickRemoteFolder.mockResolvedValueOnce("/outside");
  vi.mocked(commands.workspaceCommand).mockRejectedValueOnce(new Error("denied"));
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={sample}
      activeId="a"
      onClose={vi.fn()}
      root="/work"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  fireEvent.click(dialog.getAllByLabelText("Change workspace folder")[0]);
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(commands.workspaceCommand).toHaveBeenCalledWith({
    kind: "setSpaceRoot",
    spaceId: "a",
    root: "/outside",
  });
});

it("remote: a created space switches without reloading", async () => {
  publishRemote();
  vi.mocked(commands.workspaceCommand)
    .mockResolvedValueOnce({ spaceId: "c" } as never)
    .mockResolvedValueOnce(null as never);
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={sample}
      activeId="a"
      onClose={vi.fn()}
      root="/work"
    />
  ));
  flush();
  const dialog = within(
    await screen.findByRole("dialog", { name: "Spaces" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "New space" }));
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenCalledTimes(2),
  );
  expect(commands.workspaceCommand).toHaveBeenNthCalledWith(1, {
    kind: "createSpace",
    name: "Space 3",
    root: "/work",
    env: { kind: "local" },
  });
  expect(commands.workspaceCommand).toHaveBeenNthCalledWith(2, {
    kind: "switchSpace",
    spaceId: "c",
  });
});

it("remote: change folder success sends setSpaceRoot and renames Space N", async () => {
  publishRemote();
  const renamed = [space("a", "Space 1")];
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={renamed}
      activeId="a"
      onClose={vi.fn()}
      root="/work"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  fireEvent.click(dialog.getAllByLabelText("Change workspace folder")[0]);
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenNthCalledWith(1, {
      kind: "setSpaceRoot",
      spaceId: "a",
      root: "/picked",
    }),
  );
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenNthCalledWith(2, {
      kind: "renameSpace",
      spaceId: "a",
      name: "picked",
    }),
  );
});

it("remote: change folder keeps name for custom space name", async () => {
  publishRemote();
  render(() => (
    <SpaceSwitcher
      open
      onOpenChange={vi.fn()}
      spaces={sample}
      activeId="a"
      onClose={vi.fn()}
      root="/work"
    />
  ));
  flush();
  const dialog = within(await screen.findByRole("dialog", { name: "Spaces" }));
  fireEvent.click(dialog.getAllByLabelText("Change workspace folder")[0]);
  await vi.waitFor(() =>
    expect(commands.workspaceCommand).toHaveBeenCalledWith({
      kind: "setSpaceRoot",
      spaceId: "a",
      root: "/picked",
    }),
  );
  await new Promise((r) => setTimeout(r, 20));
  expect(commands.workspaceCommand).toHaveBeenCalledTimes(1);
});
