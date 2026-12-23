import {
  cleanup,
  fireEvent as rawEvent,
  render,
  screen,
} from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { narrowPage } from "../../tests/narrow";
import { McpManager, maskServers } from "../McpManager";

const flushHandler = <T extends (...args: never[]) => unknown>(fn: T) =>
  ((...args: Parameters<T>) => {
    fn(...args);
    flush();
  }) as T;
const fireEvent = {
  click: flushHandler(rawEvent.click),
  change: flushHandler(rawEvent.change),
  input: flushHandler(rawEvent.input),
};

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));

type Config = {
  revision: string;
  servers: Record<string, Record<string, unknown>>;
};

const masked = {
  alpha: {
    command: "node",
    args: ["server.js"],
    env: { API_KEY: "********", NODE_ENV: "********" },
    token: "********",
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("loads project config, names the file it edits and does not run servers", async () => {
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: masked });
  const view = render(() => <McpManager root="/work/repo" />);
  await view.findByText("alpha");
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  expect(bridge.invoke).toHaveBeenCalledWith("mcp_config_read", {
    root: "/work/repo",
  });
  expect(view.getByText(".mcp.json")).toBeTruthy();
  expect(view.getByText("/work/repo")).toBeTruthy();
  expect(view.getByText(/Saving starts\s+no server/)).toBeTruthy();
  expect(view.getByText(/connected without this/)).toBeTruthy();
});

const isOpen = (view: { container: Element }) =>
  view.container.querySelector("details")?.open;

it("stays folded for a project without servers and opens on a click", async () => {
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: {} });
  const view = render(() => <McpManager root="/work/repo" />);
  await view.findByLabelText("Servers JSON");
  expect(isOpen(view)).toBe(false);
  fireEvent.click(view.getByText("MCP servers for this project"));
  await vi.waitFor(() => expect(isOpen(view)).toBe(true));
  // Emptying the form again must not fold it.
  fireEvent.input(view.getByLabelText("New server name"), {
    target: { value: "beta" },
  });
  fireEvent.click(view.getByRole("button", { name: "Add server" }));
  fireEvent.click(view.getByRole("button", { name: "Remove beta" }));
  expect(isOpen(view)).toBe(true);
});

it("opens by itself when the project has servers", async () => {
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: masked });
  const view = render(() => <McpManager root="/work/repo" />);
  await view.findByText("alpha");
  expect(isOpen(view)).toBe(true);
});

it("opens by itself when the file cannot be read", async () => {
  bridge.invoke.mockRejectedValue({ code: "invalid", message: "bad file" });
  const view = render(() => <McpManager root="/work/repo" />);
  expect((await view.findByRole("alert")).textContent).toContain("bad file");
  expect(isOpen(view)).toBe(true);
});

it("syncs form and JSON, adds and removes servers, and requires review before apply", async () => {
  bridge.invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_config_read")
      return { revision: "r1", servers: masked };
    return {
      revision: "r2",
      servers: { ...masked, beta: { command: "python", args: [] } },
    };
  });
  const view = render(() => <McpManager root="/work/repo" />);
  const command = (await view.findByLabelText("Command")) as HTMLInputElement;
  const jsonBox = view.getByLabelText("Servers JSON") as HTMLTextAreaElement;
  const apply = view.getByRole("button", {
    name: "Apply changes",
  }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);

  fireEvent.change(command, { target: { value: "node --inspect" } });
  expect(JSON.parse(jsonBox.value).alpha.command).toBe("node --inspect");
  expect(JSON.parse(jsonBox.value).alpha.token).toBe("********");

  fireEvent.input(view.getByLabelText("New server name"), {
    target: { value: "beta" },
  });
  fireEvent.click(view.getByRole("button", { name: "Add server" }));
  expect(view.getByText("beta")).toBeTruthy();
  expect(JSON.parse(jsonBox.value).beta).toEqual({ command: "" });

  fireEvent.click(view.getByRole("button", { name: "Remove beta" }));
  expect(JSON.parse(jsonBox.value).beta).toBeUndefined();

  expect(apply.disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  expect(view.getByText("Review changes", { selector: "h3" })).toBeTruthy();
  expect(apply.disabled).toBe(false);

  // Editing after review invalidates the review.
  fireEvent.change(command, { target: { value: "node server.js" } });
  expect(apply.disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  fireEvent.change(command, { target: { value: "node other.js" } });
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));

  fireEvent.click(apply);
  await vi.waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(2));
  expect(bridge.invoke).toHaveBeenLastCalledWith("mcp_config_save", {
    root: "/work/repo",
    revision: "r1",
    servers: {
      alpha: {
        ...masked.alpha,
        command: "node other.js",
      },
    },
  });
});

it("edits through JSON, syncs the form and blocks invalid JSON", async () => {
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: masked });
  const view = render(() => <McpManager root="/work/repo" />);
  const jsonBox = (await view.findByLabelText(
    "Servers JSON",
  )) as HTMLTextAreaElement;
  const next = {
    gamma: {
      url: "https://example.test/mcp",
      headers: { Authorization: "Bearer secret" },
    },
  };
  fireEvent.input(jsonBox, { target: { value: JSON.stringify(next) } });
  const url = (await view.findByLabelText("URL")) as HTMLInputElement;
  expect(url.value).toBe("https://example.test/mcp");
  expect(view.queryByText("alpha")).toBeNull();

  fireEvent.input(jsonBox, { target: { value: "{ broken" } });
  expect((await view.findByRole("alert")).textContent).toContain(
    "Invalid JSON",
  );
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  expect(
    (view.getByRole("button", { name: "Apply changes" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("masks secrets in the review diff", async () => {
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: {} });
  const view = render(() => <McpManager root="/work/repo" />);
  const jsonBox = (await view.findByLabelText(
    "Servers JSON",
  )) as HTMLTextAreaElement;
  fireEvent.input(jsonBox, {
    target: {
      value: JSON.stringify({
        gamma: {
          command: "run",
          env: { PASSWORD: "hunter2" },
          authorization: "Bearer abc123",
        },
      }),
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  const review = view.getByLabelText("Change review");
  expect(review.textContent).toContain("********");
  expect(review.textContent).not.toContain("hunter2");
  expect(review.textContent).not.toContain("abc123");
  expect(maskServers({ a: { token: "x" } }).a.token).toBe("********");
});

it("resets on root change and ignores stale read responses", async () => {
  const pending: Array<(value: Config) => void> = [];
  bridge.invoke.mockImplementation(
    (_command: string, _args: { root: string }) =>
      new Promise<Config>((resolve) => pending.push(resolve)),
  );
  const [root, setRoot] = createSignal("/a");
  const view = render(() => <McpManager root={root()} />);
  expect(pending.length).toBe(1);

  setRoot("/b");
  await vi.waitFor(() => expect(pending.length).toBe(2));
  expect(view.queryByText("alpha")).toBeNull();

  pending[1]({ revision: "rb", servers: { beta: { command: "b" } } });
  await view.findByText("beta");
  pending[0]({ revision: "ra", servers: { alpha: { command: "a" } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(view.queryByText("alpha")).toBeNull();
  expect(view.getByText("beta")).toBeTruthy();
  expect(bridge.invoke).toHaveBeenNthCalledWith(2, "mcp_config_read", {
    root: "/b",
  });
});

it("reports stale revision on save and offers reload", async () => {
  bridge.invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_config_read")
      return { revision: "r1", servers: masked };
    throw { code: "stale_revision", message: "stale revision" };
  });
  const view = render(() => <McpManager root="/work/repo" />);
  const command = (await view.findByLabelText("Command")) as HTMLInputElement;
  fireEvent.change(command, { target: { value: "changed" } });
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  fireEvent.click(view.getByRole("button", { name: "Apply changes" }));
  await vi.waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain("stale revision"),
  );
  expect(view.getByRole("button", { name: "Reload" })).toBeTruthy();
  expect(
    (view.getByRole("button", { name: "Apply changes" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("replaces baseline with the saved config and requires a new review", async () => {
  bridge.invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_config_read")
      return { revision: "r1", servers: masked };
    return {
      revision: "r2",
      servers: {
        alpha: { ...masked.alpha, command: "saved" },
        beta: { command: "added" },
      },
    };
  });
  const view = render(() => <McpManager root="/work/repo" />);
  const command = (await view.findByLabelText("Command")) as HTMLInputElement;
  fireEvent.change(command, { target: { value: "saved" } });
  fireEvent.click(view.getByRole("button", { name: "Review changes" }));
  fireEvent.click(view.getByRole("button", { name: "Apply changes" }));
  await view.findByText("beta");
  expect((command as HTMLInputElement).value).toBe("saved");
  expect(
    (view.getByRole("button", { name: "Apply changes" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (view.getByRole("button", { name: "Review changes" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("shows a server as one row with a menu at phone width", async () => {
  narrowPage();
  bridge.invoke.mockResolvedValue({ revision: "r1", servers: masked });
  const view = render(() => <McpManager root="/work/repo" />);
  await view.findByText("alpha");
  expect(view.queryByLabelText("Command")).toBeNull();
  const more = view.getByRole("button", { name: "More for alpha" });
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  expect((view.getByLabelText("Command") as HTMLInputElement).value).toBe(
    "node",
  );
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  expect(view.queryByRole("button", { name: "More for alpha" })).toBeNull();
});
