// §7.4: remote SCM is read-only; a row opens a scoped diff.
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scm = vi.hoisted(() => ({
  state: () => ({ state: "open", repoId: "r1", summaryTopic: "git:r1", filesTopic: "git:r1:files" }),
}));
const api = vi.hoisted(() => ({
  gitDiffScoped: vi.fn(),
  fsReadFileScoped: vi.fn(),
}));
vi.mock("../remoteScm", () => ({
  remoteScmState: scm.state,
  useDynamicTopic: (topic: () => string | null) =>
    () => (topic() === "git:r1" ? summary : topic() === "git:r1:files" ? files : undefined),
}));
vi.mock("@/web/remoteApi", () => api);

import { RemoteSourceControl } from "../RemoteSourceControl";

const summary = {
  repoRoot: "/work/repo",
  branch: "dydev",
  upstream: "origin/dydev",
  ahead: 1,
  behind: 0,
  isDetached: false,
  isLoading: false,
  truncated: false,
  changedCount: 2,
  stagedCount: 0,
  unstagedCount: 2,
  localError: null,
  lastRemoteError: null,
};
const files = {
  "src/a.ts": {
    path: "src/a.ts",
    originalPath: null,
    indexStatus: " ",
    worktreeStatus: "M",
    staged: false,
    unstaged: true,
    untracked: false,
    statusLabel: "Modified",
  },
  "src/b.ts": {
    path: "src/b.ts",
    originalPath: null,
    indexStatus: " ",
    worktreeStatus: "M",
    staged: false,
    unstaged: true,
    untracked: true,
    statusLabel: "Untracked",
  },
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(0);
  api.gitDiffScoped.mockResolvedValue({
    isBinary: false,
    truncated: false,
    fallbackPatch: "+let a = 1;",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders branch and files with no mutating Git button", () => {
  const view = render(() => <RemoteSourceControl spaceId="s1" />);
  expect(view.getByText("dydev")).toBeTruthy();
  expect(view.getByText("src/a.ts")).toBeTruthy();
  expect(view.getByText("src/b.ts")).toBeTruthy();
  expect(view.getByText("?" )).toBeTruthy();
  const labels = view
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "");
  for (const label of labels)
    expect(label).not.toMatch(/stage|commit|push|pull|discard|checkout/i);
});

it("opens a scoped diff when a row is clicked", async () => {
  const view = render(() => <RemoteSourceControl spaceId="s1" />);
  fireEvent.click(view.getByText("src/a.ts"));
  await vi.waitFor(() =>
    expect(api.gitDiffScoped).toHaveBeenCalledWith({
      spaceId: "s1",
      repoId: "r1",
      path: "src/a.ts",
      staged: false,
    }),
  );
  expect(await view.findByText("+let a = 1;")).toBeTruthy();
});
