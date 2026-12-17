// §9.3: the remote picker navigates, Up is disabled at the root, Use resolves.
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flush } from "solid-js";

const api = vi.hoisted(() => ({ fsListDirsScoped: vi.fn() }));
vi.mock("@/web/remoteApi", () => api);

import { BrowserFolderPicker } from "../BrowserFolderPicker";
import {
  folderPickerRequest,
  pickRemoteFolder,
  settleFolderPicker,
} from "../folderPickerStore";
import { workspacePickFolder } from "../nativeAdmin";

const root = {
  path: "/space/root",
  parent: null,
  dirs: [
    { name: "src", path: "/space/root/src" },
    { name: "docs", path: "/space/root/docs" },
  ],
  truncated: false,
};
const nested = {
  path: "/space/root/src",
  parent: "/space/root",
  dirs: [],
  truncated: false,
};

beforeEach(() => {
  settleFolderPicker(null);
  api.fsListDirsScoped.mockReset();
});

afterEach(cleanup);

async function openPicker() {
  api.fsListDirsScoped.mockResolvedValueOnce(root);
  const promise = pickRemoteFolder("s1");
  const view = render(() => <BrowserFolderPicker />);
  flush();
  return { view, promise };
}

it("navigates into a folder, keeps Up enabled below the root, and resolves the path", async () => {
  const { view, promise } = await openPicker();
  expect(api.fsListDirsScoped).toHaveBeenCalledWith("s1", undefined);
  await view.findByRole("button", { name: "src" });
  const up = view.getByRole("button", { name: "Up" }) as HTMLButtonElement;
  expect(up.disabled).toBe(true);

  api.fsListDirsScoped.mockResolvedValueOnce(nested);
  fireEvent.click(await view.findByRole("button", { name: "src" }));
  flush();
  expect(api.fsListDirsScoped).toHaveBeenLastCalledWith("s1", "/space/root/src");
  await vi.waitFor(() =>
    expect((view.getByRole("button", { name: "Up" }) as HTMLButtonElement).disabled).toBe(false),
  );

  fireEvent.click(view.getByRole("button", { name: "Use this folder" }));
  flush();
  await expect(promise).resolves.toBe("/space/root/src");
  expect(folderPickerRequest()).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
});

it("Up stays disabled at the root and Cancel resolves null", async () => {
  const { view, promise } = await openPicker();
  await view.findByRole("button", { name: "src" });
  expect((view.getByRole("button", { name: "Up" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Cancel folder picker" }));
  flush();
  await expect(promise).resolves.toBeNull();
});

it("Escape closes the picker with null", async () => {
  const { view, promise } = await openPicker();
  fireEvent.keyDown(window, { key: "Escape" });
  flush();
  await expect(promise).resolves.toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
});

it("surfaces a listing error", async () => {
  api.fsListDirsScoped.mockRejectedValueOnce(new Error("outside the space"));
  pickRemoteFolder("s1");
  const view = render(() => <BrowserFolderPicker />);
  flush();
  expect((await view.findByRole("alert")).textContent).toContain("outside the space");
});

it("the native picker calls workspace_pick_folder with the default path", async () => {
  const invoke = vi.fn(async () => "/picked");
  vi.doMock("@tauri-apps/api/core", () => ({ invoke }));
  vi.resetModules();
  const { workspacePickFolder: pick } = await import("../nativeAdmin");
  vi.mocked(invoke).mockClear();
  // Re-import picks up the mocked Tauri core; assert the raw command shape.
  await pick("/space/root");
  expect(invoke).toHaveBeenCalledWith("workspace_pick_folder", {
    defaultPath: "/space/root",
  });
});

// Keep the direct import referenced so unused-import lint stays quiet when the
// dynamic import path above is skipped by the bundler.
void workspacePickFolder;
