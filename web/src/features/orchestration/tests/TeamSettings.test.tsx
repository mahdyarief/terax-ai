import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import TeamSettings, { type Team } from "../TeamSettings";

// A fixed list: the real one arrives from the host's settings topic.
vi.mock("@/features/agents", () => ({
  agentSettings: () => undefined,
  enabledAgentProfiles: () =>
    ["Claude", "Codex", "Antigravity", "OpenCode"].map((label) => ({
      id: label.toLowerCase(),
      label,
    })),
}));

afterEach(cleanup);

const makeTeam = (patch: Partial<Team> = {}): Team => ({
  revision: 7,
  instructions: "",
  skills: [],
  shared: [],
  roles: [],
  mcp: false,
  ...patch,
});

function setup(
  patch: Partial<Team> = {},
  discover?: () => Promise<
    { id: string; text: string; source: string; revision: string }[]
  >,
) {
  const team = makeTeam(patch);
  const save = vi.fn<(team: Team) => Promise<void>>().mockResolvedValue();
  const close = vi.fn();
  const view = render(() => (
    <TeamSettings team={team} save={save} close={close} discover={discover} />
  ));
  flush();
  return { view, save, close, team };
}

it("clones the draft, keeps revision, and saves shared settings with MCP on", async () => {
  const { view, save, team } = setup({
    skills: [{ id: "style", text: "Use tabs" }],
    shared: ["style"],
    roles: [
      { id: "impl", provider: "claude", instructions: "Implement", skills: [] },
    ],
  });
  const instructions = view.getByRole("textbox", {
    name: "Shared instructions",
  }) as HTMLTextAreaElement;
  fireEvent.input(instructions, {
    target: { value: "Be concise\nNo secrets" },
  });
  flush();

  const mcp = view.getByRole("checkbox", {
    name: "Enable MCP",
  }) as HTMLInputElement;
  expect(mcp.checked).toBe(false);
  fireEvent.click(mcp);
  flush();
  expect(mcp.checked).toBe(true);

  fireEvent.click(view.getByRole("button", { name: "Add skill" }));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Add role" }));
  flush();
  const skillId = view.getByRole("textbox", {
    name: "Skill 2 id",
  }) as HTMLInputElement;
  expect(skillId.value).toBe("skill-2");
  fireEvent.input(view.getByRole("textbox", { name: "Skill 2 text" }), {
    target: { value: "Explain diffs" },
  });
  flush();
  fireEvent.click(view.getByRole("checkbox", { name: "Shared skill skill-2" }));
  flush();

  const roleId = view.getByRole("textbox", {
    name: "Role 2 id",
  }) as HTMLInputElement;
  fireEvent.input(roleId, { target: { value: "review-2" } });
  flush();
  const provider = view.getByRole("combobox", {
    name: "Role 2 agent",
  }) as HTMLSelectElement;
  fireEvent.change(provider, { target: { value: "codex" } });
  flush();
  fireEvent.input(view.getByRole("textbox", { name: "Role 2 instructions" }), {
    target: { value: "Review carefully" },
  });
  flush();
  fireEvent.click(view.getByRole("checkbox", { name: "Role 2 skill skill-2" }));
  flush();

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toEqual({
    revision: 7,
    instructions: "Be concise\nNo secrets",
    skills: [
      { id: "style", text: "Use tabs" },
      { id: "skill-2", text: "Explain diffs" },
    ],
    shared: ["style", "skill-2"],
    roles: [
      { id: "impl", provider: "claude", instructions: "Implement", skills: [] },
      {
        id: "review-2",
        provider: "codex",
        instructions: "Review carefully",
        skills: ["skill-2"],
      },
    ],
    mcp: true,
    models: [],
  });
  // The caller's team object was never mutated.
  expect(team.skills).toEqual([{ id: "style", text: "Use tabs" }]);
  expect(team.shared).toEqual(["style"]);
  expect(team.mcp).toBe(false);
  expect(team.roles[0].skills).toEqual([]);
});

it("keeps drafts intact after a failed save and can retry", async () => {
  const { view, save } = setup();
  const instructions = view.getByRole("textbox", {
    name: "Shared instructions",
  }) as HTMLTextAreaElement;
  fireEvent.input(instructions, { target: { value: "Draft text" } });
  flush();
  save.mockRejectedValueOnce(new Error("Cannot save team settings"));
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("The team settings could not be saved.");
  expect(instructions.value).toBe("Draft text");
  expect(
    (view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled,
  ).toBe(false);

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][0].instructions).toBe("Draft text");
  expect(view.queryByRole("alert")).toBeNull();
});

it("rejects malformed or duplicate ids and disables save", () => {
  const { view, save } = setup({
    skills: [
      { id: "alpha", text: "" },
      { id: "beta", text: "" },
    ],
  });
  const first = view.getByRole("textbox", {
    name: "Skill 1 id",
  }) as HTMLInputElement;
  const saveButton = () =>
    view.getByRole("button", { name: "Save" }) as HTMLButtonElement;

  fireEvent.input(first, { target: { value: "bad id" } });
  flush();
  expect(saveButton().disabled).toBe(true);
  fireEvent.input(first, { target: { value: "bad/id" } });
  flush();
  expect(saveButton().disabled).toBe(true);
  fireEvent.input(first, { target: { value: "beta" } });
  flush();
  expect(saveButton().disabled).toBe(true);
  fireEvent.input(first, { target: { value: "alpha" } });
  flush();
  expect(saveButton().disabled).toBe(false);

  fireEvent.click(view.getByRole("button", { name: "Add role" }));
  flush();
  fireEvent.input(view.getByRole("textbox", { name: "Role 1 id" }), {
    target: { value: "r 1" },
  });
  flush();
  expect(saveButton().disabled).toBe(true);
  fireEvent.input(view.getByRole("textbox", { name: "Role 1 id" }), {
    target: { value: "role_1-a" },
  });
  flush();
  expect(saveButton().disabled).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it("renames skill refs and prunes them when a skill is removed", async () => {
  const { view, save } = setup({
    skills: [
      { id: "one", text: "One" },
      { id: "two", text: "Two" },
    ],
    shared: ["one"],
    roles: [
      { id: "impl", provider: "claude", instructions: "", skills: ["one"] },
    ],
  });
  const firstId = view.getByRole("textbox", {
    name: "Skill 1 id",
  }) as HTMLInputElement;
  fireEvent.input(firstId, { target: { value: "uno" } });
  flush();
  expect(
    (
      view.getByRole("checkbox", {
        name: "Shared skill uno",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (
      view.getByRole("checkbox", {
        name: "Role 1 skill uno",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);

  fireEvent.click(view.getByRole("button", { name: "Remove skill 1" }));
  flush();
  expect(view.getByRole("textbox", { name: "Skill 1 id" })).toHaveProperty(
    "value",
    "two",
  );
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    revision: 7,
    skills: [{ id: "two", text: "Two" }],
    shared: [],
    roles: [{ id: "impl", skills: [] }],
  });
});

it("duplicates a role once per click with a unique id and saves the copy", async () => {
  const { view, save } = setup({
    roles: [
      { id: "impl", provider: "codex", instructions: "Build", skills: ["a"] },
    ],
    skills: [{ id: "a", text: "" }],
    shared: ["a"],
  });
  const button = view.getByRole("button", { name: "Duplicate role 1" });
  fireEvent.click(button);
  fireEvent.click(button, { detail: 2 });
  flush();
  const second = view.getByRole("textbox", {
    name: "Role 2 id",
  }) as HTMLInputElement;
  expect(second.value).toBe("impl-copy");
  expect(
    (
      view.getByRole("textbox", {
        name: "Role 2 instructions",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("Build");
  expect(
    (view.getByRole("combobox", { name: "Role 2 agent" }) as HTMLSelectElement)
      .value,
  ).toBe("codex");
  expect(
    (view.getByRole("checkbox", { name: "Role 2 skill a" }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(view.getByRole("button", { name: "Duplicate role 1" }));
  flush();
  expect(
    (view.getByRole("textbox", { name: "Role 2 id" }) as HTMLInputElement)
      .value,
  ).toBe("impl-copy-2");

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].roles).toEqual([
    { id: "impl", provider: "codex", instructions: "Build", skills: ["a"] },
    {
      id: "impl-copy-2",
      provider: "codex",
      instructions: "Build",
      skills: ["a"],
    },
    {
      id: "impl-copy",
      provider: "codex",
      instructions: "Build",
      skills: ["a"],
    },
  ]);
  expect(save.mock.calls[0][0].shared).toEqual(["a"]);
});

it("keeps the original role when saving a duplicate fails", async () => {
  const { view, save } = setup({
    roles: [
      { id: "impl", provider: "claude", instructions: "Build", skills: [] },
    ],
  });
  save.mockRejectedValueOnce(new Error("Settings changed."));
  fireEvent.click(view.getByRole("button", { name: "Duplicate role 1" }));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Settings changed.");
  expect(
    (view.getByRole("textbox", { name: "Role 1 id" }) as HTMLInputElement)
      .value,
  ).toBe("impl");
  expect(
    (view.getByRole("textbox", { name: "Role 2 id" }) as HTMLInputElement)
      .value,
  ).toBe("impl-copy");
});

it("filters skills in memory and keeps hidden selections intact", async () => {
  const { view, save } = setup({
    skills: [
      { id: "style", text: "Use tabs" },
      { id: "review", text: "Check diffs" },
    ],
    shared: ["review"],
  });
  const filter = view.getByRole("textbox", {
    name: "Filter skills",
  }) as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "STY" } });
  flush();
  expect(view.getByRole("textbox", { name: "Skill 1 id" })).toBeTruthy();
  expect(view.queryByRole("textbox", { name: "Skill 2 id" })).toBeNull();
  expect(save).not.toHaveBeenCalled();

  const review = view.getByRole("checkbox", {
    name: "Shared skill review",
  }) as HTMLInputElement;
  expect(review.checked).toBe(true);

  fireEvent.input(filter, { target: { value: "nothing-here" } });
  flush();
  expect(view.getByText('No skills match "nothing-here".')).toBeTruthy();
  expect(
    (
      view.getByRole("checkbox", {
        name: "Shared skill review",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);

  fireEvent.input(filter, { target: { value: "" } });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].skills).toEqual([
    { id: "style", text: "Use tabs" },
    { id: "review", text: "Check diffs" },
  ]);
  expect(save.mock.calls[0][0].shared).toEqual(["review"]);
});

it("keeps an edited skill row visible even when it stops matching the filter", () => {
  const { view } = setup({
    skills: [{ id: "style", text: "Use tabs" }],
  });
  const filter = view.getByRole("textbox", {
    name: "Filter skills",
  }) as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "tabs" } });
  flush();
  const text = view.getByRole("textbox", {
    name: "Skill 1 text",
  }) as HTMLTextAreaElement;
  fireEvent.focus(text);
  fireEvent.input(text, { target: { value: "Use spaces" } });
  flush();
  expect(
    (view.getByRole("textbox", { name: "Skill 1 text" }) as HTMLTextAreaElement)
      .value,
  ).toBe("Use spaces");
  expect(view.queryByText('No skills match "tabs".')).toBeNull();

  fireEvent.input(filter, { target: { value: "zzz" } });
  flush();
  expect(view.queryByRole("textbox", { name: "Skill 1 text" })).toBeNull();
});

it("keeps a filtered skill row mounted when its id field blurs", () => {
  const { view } = setup({
    skills: [{ id: "style", text: "Use tabs" }],
  });
  const filter = view.getByRole("textbox", {
    name: "Filter skills",
  }) as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "style" } });
  flush();
  const id = view.getByRole("textbox", {
    name: "Skill 1 id",
  }) as HTMLInputElement;
  fireEvent.focus(id);
  fireEvent.input(id, { target: { value: "other" } });
  flush();
  fireEvent.blur(id);
  flush();
  const text = view.getByRole("textbox", {
    name: "Skill 1 text",
  }) as HTMLTextAreaElement;
  fireEvent.focus(text);
  fireEvent.input(text, { target: { value: "Use spaces" } });
  flush();
  expect(
    (view.getByRole("textbox", { name: "Skill 1 text" }) as HTMLTextAreaElement)
      .value,
  ).toBe("Use spaces");
});

it("clears an active filter when adding a skill or a discovered skill", async () => {
  const discover = vi.fn().mockResolvedValue([
    {
      id: "review",
      text: "Check diffs",
      source: "skills/review/SKILL.md",
      revision: "r2",
    },
  ]);
  const { view } = setup(
    { skills: [{ id: "style", text: "Use tabs" }] },
    discover,
  );
  fireEvent.click(
    view.getByRole("button", { name: "Discover workspace skills" }),
  );
  flush();
  await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
  const filter = view.getByRole("textbox", {
    name: "Filter skills",
  }) as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "style" } });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Add skill" }));
  flush();
  expect(filter.value).toBe("");
  expect(view.getByRole("textbox", { name: "Skill 2 id" })).toBeTruthy();

  fireEvent.input(filter, { target: { value: "review" } });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Add review to draft" }));
  flush();
  expect(filter.value).toBe("");
  expect(
    (view.getByRole("textbox", { name: "Skill 3 id" }) as HTMLInputElement)
      .value,
  ).toBe("review");
});

it("keeps duplicated long role ids within 64 characters and unique", async () => {
  const long = "a".repeat(64);
  const { view, save } = setup({
    roles: [{ id: long, provider: "claude", instructions: "", skills: [] }],
  });
  fireEvent.click(view.getByRole("button", { name: "Duplicate role 1" }));
  flush();
  const second = view.getByRole("textbox", {
    name: "Role 2 id",
  }) as HTMLInputElement;
  const firstCopy = second.value;
  expect(firstCopy.length).toBe(64);
  expect(firstCopy.endsWith("-copy")).toBe(true);
  expect(
    (view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled,
  ).toBe(false);

  fireEvent.click(view.getByRole("button", { name: "Duplicate role 1" }));
  flush();
  const copy2 = view.getByRole("textbox", {
    name: "Role 2 id",
  }) as HTMLInputElement;
  expect(copy2.value.length).toBe(64);
  expect(copy2.value.endsWith("-copy-2")).toBe(true);
  expect(copy2.value).not.toBe(firstCopy);

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const ids = save.mock.calls[0][0].roles.map((role) => role.id);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
  expect(ids.every((id) => id.length <= 64)).toBe(true);
});

it("filters discovered skills by source without new requests", async () => {
  const discover = vi.fn().mockResolvedValue([
    {
      id: "style",
      text: "Use tabs",
      source: ".claude/skills/style/SKILL.md",
      revision: "r1",
    },
    {
      id: "review",
      text: "Check diffs",
      source: "skills/review/SKILL.md",
      revision: "r2",
    },
  ]);
  const { view } = setup({}, discover);
  fireEvent.click(
    view.getByRole("button", { name: "Discover workspace skills" }),
  );
  flush();
  await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
  const filter = view.getByRole("textbox", {
    name: "Filter skills",
  }) as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "claude" } });
  flush();
  expect(view.getByRole("button", { name: "Add style to draft" })).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Add review to draft" }),
  ).toBeNull();
  expect(discover).toHaveBeenCalledTimes(1);
});

it("adds and removes roles, supports both providers, and closes without saving", async () => {
  const { view, save, close } = setup();
  fireEvent.click(view.getByRole("button", { name: "Add role" }));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Add role" }));
  flush();
  const provider = view.getByRole("combobox", {
    name: "Role 2 agent",
  }) as HTMLSelectElement;
  fireEvent.change(provider, { target: { value: "codex" } });
  flush();
  expect(provider.value).toBe("codex");
  expect([...provider.options].map((option) => option.value)).toEqual(
    enabledAgentProfiles(agentSettings()).map((agent) => agent.id),
  );

  fireEvent.click(view.getByRole("button", { name: "Remove role 1" }));
  flush();
  expect(
    (view.getByRole("textbox", { name: "Role 1 id" }) as HTMLInputElement)
      .value,
  ).toBe("role-2");

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].roles).toMatchObject([
    { id: "role-2", provider: "codex" },
  ]);

  await vi.waitFor(() => {
    flush();
    expect(
      (view.getByRole("button", { name: "Close" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
  fireEvent.click(view.getByRole("button", { name: "Close" }));
  flush();
  expect(close).toHaveBeenCalledTimes(1);
});

it("discovers workspace skills, previews them, and adds only unchosen ids to the draft", async () => {
  const discover = vi.fn().mockResolvedValue([
    {
      id: "style",
      text: "Use tabs",
      source: ".claude/skills/style/SKILL.md",
      revision: "rev-1",
    },
    {
      id: "review",
      text: "Check diffs",
      source: "skills/review/SKILL.md",
      revision: "rev-2",
    },
  ]);
  const { view, save } = setup(
    { skills: [{ id: "style", text: "Keep me" }], instructions: "Manual" },
    discover,
  );
  fireEvent.click(
    view.getByRole("button", { name: "Discover workspace skills" }),
  );
  flush();
  await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
  const addReview = await view.findByRole("button", {
    name: "Add review to draft",
  });
  const addStyle = view.getByRole("button", {
    name: "Add style to draft",
  }) as HTMLButtonElement;
  expect(addStyle.disabled).toBe(true);
  expect(view.getByText(".claude/skills/style/SKILL.md · rev-1")).toBeTruthy();
  expect(view.getByText("Check diffs")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(addReview);
  flush();
  const secondId = view.getByRole("textbox", {
    name: "Skill 2 id",
  }) as HTMLInputElement;
  const secondText = view.getByRole("textbox", {
    name: "Skill 2 text",
  }) as HTMLTextAreaElement;
  expect(secondId.value).toBe("review");
  expect(secondText.value).toBe("Check diffs");
  expect(
    (
      view.getByRole("button", {
        name: "Add review to draft",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  fireEvent.input(secondText, { target: { value: "Edited draft" } });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    instructions: "Manual",
    skills: [
      { id: "style", text: "Keep me" },
      { id: "review", text: "Edited draft" },
    ],
  });
});

it("retains discover errors without dropping manual edits and disables while discovering", async () => {
  let rejectDiscover!: (e: Error) => void;
  const discover = vi.fn(
    () => new Promise<never>((_, reject) => (rejectDiscover = reject)),
  );
  const { view } = setup({ instructions: "Draft" }, discover);
  const instructions = view.getByRole("textbox", {
    name: "Shared instructions",
  }) as HTMLTextAreaElement;
  fireEvent.input(instructions, { target: { value: "Typed" } });
  flush();
  const button = view.getByRole("button", {
    name: "Discover workspace skills",
  }) as HTMLButtonElement;
  fireEvent.click(button);
  flush();
  expect(button.disabled).toBe(true);
  rejectDiscover(new Error("Cannot read skills directory"));
  flush();
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(
    "The skills folder of this Space could not be read.",
  );
  expect(instructions.value).toBe("Typed");
  expect(button.disabled).toBe(false);
});

it("submits once while a save is in flight and never issues a nested call", async () => {
  const { view, save } = setup({
    instructions: "Ready",
  });
  let resolveSave!: () => void;
  save.mockImplementationOnce(
    () => new Promise<void>((resolve) => (resolveSave = resolve)),
  );
  const button = view.getByRole("button", { name: "Save" });
  fireEvent.click(button);
  flush();
  fireEvent.click(button);
  flush();
  expect(save).toHaveBeenCalledTimes(1);
  expect(
    (
      view.getByRole("textbox", {
        name: "Shared instructions",
      }) as HTMLTextAreaElement
    ).readOnly,
  ).toBe(true);
  resolveSave();
  await vi.waitFor(() =>
    expect(
      (view.getByRole("button", { name: "Save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(save).toHaveBeenCalledTimes(1);
});

it("loads old settings without models, then adds, validates and removes entries", async () => {
  const { view, save } = setup();
  const add = view.getByRole("button", { name: "Add allowed model" });
  const saveButton = view.getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;
  const name = (n: number) =>
    view.getByRole("textbox", { name: `Allowed model ${n} name` });
  const type = (n: number, value: string) => {
    fireEvent.input(name(n), { target: { value } });
    flush();
  };
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(add);
  flush();
  expect(saveButton.disabled).toBe(true);
  for (const bad of ["-opus", "a b", "x".repeat(65)]) {
    type(1, bad);
    expect(saveButton.disabled).toBe(true);
  }
  type(1, "claude-opus[1m]");
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(add);
  flush();
  type(2, "claude-opus[1m]");
  expect(saveButton.disabled).toBe(true);
  fireEvent.change(
    view.getByRole("combobox", { name: "Allowed model 2 agent" }),
    { target: { value: "codex" } },
  );
  flush();
  type(2, "gpt-5");
  fireEvent.click(view.getByRole("button", { name: "Remove allowed model 1" }));
  flush();
  fireEvent.click(saveButton);
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].models).toEqual([
    { provider: "codex", model: "gpt-5" },
  ]);
});

it("stops at sixteen allowed models and places them above roles", () => {
  const { view } = setup({
    models: Array.from({ length: 16 }, (_, i) => ({
      provider: "claude",
      model: `m${i}`,
    })),
  });
  expect(view.queryByRole("button", { name: "Add allowed model" })).toBeNull();
  expect(
    view
      .getByText("Allowed models")
      .compareDocumentPosition(view.getByText("Roles (optional presets)")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(view.getByText("Skills (optional presets)")).toBeTruthy();
});

it("keeps a role whose agent is no longer offered and lists the shared agents", async () => {
  const { view, save } = setup({
    roles: [
      { id: "old", provider: "commandcode", instructions: "", skills: [] },
    ],
  });
  const select = view.getByRole("combobox", {
    name: "Role 1 agent",
  }) as HTMLSelectElement;
  expect(select.value).toBe("commandcode");
  expect([...select.options].map((o) => o.value)).toEqual(
    expect.arrayContaining(["claude", "codex", "antigravity", "opencode"]),
  );
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].roles[0].provider).toBe("commandcode");
});

it("keeps coordinator and approval when saving shared settings", async () => {
  const { view, save } = setup({
    coordinator: { provider: "claude", model: "opus", instructions: "Wait" },
    approval: "always",
  });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].coordinator).toEqual({
    provider: "claude",
    model: "opus",
    instructions: "Wait",
  });
  expect(save.mock.calls[0][0].approval).toBe("always");
});
