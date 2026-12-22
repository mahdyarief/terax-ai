import { errorMessage } from "@/core/errorMessage";
import { Button } from "@/ui/button";
import { createMemo, createSignal, For, Show } from "solid-js";

export type Team = {
  revision: number;
  instructions: string;
  skills: { id: string; text: string }[];
  shared: string[];
  roles: {
    id: string;
    provider: string;
    instructions: string;
    skills: string[];
  }[];
  mcp: boolean;
  // Settings saved before the list existed have no field; empty means any model.
  models?: { provider: string; model: string }[];
};

export type DiscoveredSkill = {
  id: string;
  text: string;
  source: string;
  revision: string;
};

type Props = {
  team: Team;
  save: (team: Team) => Promise<void>;
  close: () => void;
  discover?: () => Promise<DiscoveredSkill[]>;
};

const MAX_SKILLS = 32;
const MAX_ROLES = 16;
const MAX_MODELS = 16;
export const MODEL_PATTERN = /^(?!-)[A-Za-z0-9._:/[\]-]{1,64}$/;
// worker_roles.rs valid_id allows at most 64 bytes.
const ROLE_ID_MAX = 64;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const cloneTeam = (team: Team): Team => ({
  revision: team.revision,
  instructions: team.instructions,
  skills: team.skills.map((skill) => ({ ...skill })),
  shared: [...team.shared],
  roles: team.roles.map((role) => ({ ...role, skills: [...role.skills] })),
  mcp: team.mcp === true,
  models: (team.models ?? []).map((entry) => ({ ...entry })),
});

export default function TeamSettings(props: Props) {
  const [draft, setDraft] = createSignal<Team>(cloneTeam(props.team));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let pending = false;

  // Solid may batch two clicks before the disabled state is committed.
  async function save() {
    if (pending || !valid() || !modelsValid()) return;
    pending = true;
    setBusy(true);
    setError("");
    try {
      await props.save(cloneTeam(draft()));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      pending = false;
      setBusy(false);
    }
  }

  const models = () => draft().models ?? [];
  function setModel(
    i: number,
    patch: Partial<{ provider: string; model: string }>,
  ) {
    setDraft({
      ...draft(),
      models: models().map((entry, j) =>
        j === i ? { ...entry, ...patch } : entry,
      ),
    });
  }
  const modelsValid = createMemo(
    () =>
      models().length <= MAX_MODELS &&
      models().every(
        (m) =>
          (m.provider === "claude" || m.provider === "codex") &&
          MODEL_PATTERN.test(m.model),
      ) &&
      new Set(models().map((m) => `${m.provider} ${m.model}`)).size ===
        models().length,
  );

  function setRole(i: number, patch: Partial<Team["roles"][number]>) {
    setDraft({
      ...draft(),
      roles: draft().roles.map((role, j) =>
        j === i ? { ...role, ...patch } : role,
      ),
    });
  }

  function updateSkillId(i: number, id: string) {
    const previous = draft().skills[i].id;
    const skills = draft().skills.map((skill, j) =>
      j === i ? { ...skill, id } : skill,
    );
    if (previous === id) {
      setDraft({ ...draft(), skills });
      return;
    }
    const rename = (ids: string[]) =>
      ids.map((ref) => (ref === previous ? id : ref));
    setDraft({
      ...draft(),
      skills,
      shared: rename(draft().shared),
      roles: draft().roles.map((role) => ({
        ...role,
        skills: rename(role.skills),
      })),
    });
  }

  function toggleSharedSkill(id: string, on: boolean) {
    const shared = on
      ? [...draft().shared.filter((ref) => ref !== id), id]
      : draft().shared.filter((ref) => ref !== id);
    setDraft({ ...draft(), shared });
  }

  function toggleRoleSkill(i: number, id: string, on: boolean) {
    const role = draft().roles[i];
    const skills = on
      ? [...role.skills.filter((ref) => ref !== id), id]
      : role.skills.filter((ref) => ref !== id);
    setRole(i, { skills });
  }

  const [discovering, setDiscovering] = createSignal(false);
  const [discovered, setDiscovered] = createSignal<DiscoveredSkill[]>([]);
  const [discoverError, setDiscoverError] = createSignal("");
  let discoverPending = false;

  async function discoverSkills() {
    if (!props.discover || discoverPending) return;
    discoverPending = true;
    setDiscovering(true);
    setDiscoverError("");
    try {
      setDiscovered(await props.discover());
    } catch (e) {
      setDiscoverError(errorMessage(e));
    } finally {
      discoverPending = false;
      setDiscovering(false);
    }
  }

  const draftSkillIds = createMemo(
    () => new Set(draft().skills.map((skill) => skill.id)),
  );
  const [query, setQuery] = createSignal("");
  const needle = createMemo(() => query().trim().toLowerCase());
  const matches = (id: string, text: string) => {
    const q = needle();
    return !q || id.toLowerCase().includes(q) || text.toLowerCase().includes(q);
  };
  // A row stays visible while it is edited, even if the edit stops matching.
  const [editing, setEditing] = createSignal(-1);
  const skillVisible = (i: number, id: string, text: string) =>
    i === editing() || matches(id, text);
  const noSkillMatch = createMemo(
    () =>
      !!needle() &&
      !draft().skills.some(
        (skill, i) => i === editing() || matches(skill.id, skill.text),
      ),
  );

  function addDiscoveredSkill(skill: DiscoveredSkill) {
    if (draft().skills.length >= MAX_SKILLS || draftSkillIds().has(skill.id))
      return;
    setQuery("");
    setDraft({
      ...draft(),
      skills: [...draft().skills, { id: skill.id, text: skill.text }],
    });
  }

  function addSkill() {
    const skills = draft().skills;
    if (skills.length >= MAX_SKILLS) return;
    const taken = new Set(skills.map((skill) => skill.id));
    let n = skills.length + 1;
    while (taken.has(`skill-${n}`)) n++;
    setQuery("");
    setDraft({
      ...draft(),
      skills: [...skills, { id: `skill-${n}`, text: "" }],
    });
  }

  function removeSkill(i: number) {
    setEditing(-1);
    const id = draft().skills[i].id;
    setDraft({
      ...draft(),
      skills: draft().skills.filter((_, j) => j !== i),
      shared: draft().shared.filter((ref) => ref !== id),
      roles: draft().roles.map((role) => ({
        ...role,
        skills: role.skills.filter((ref) => ref !== id),
      })),
    });
  }

  function addRole() {
    const roles = draft().roles;
    if (roles.length >= MAX_ROLES) return;
    const taken = new Set(roles.map((role) => role.id));
    let n = roles.length + 1;
    while (taken.has(`role-${n}`)) n++;
    setDraft({
      ...draft(),
      roles: [
        ...roles,
        {
          id: `role-${n}`,
          provider: "claude",
          instructions: "",
          skills: [],
        },
      ],
    });
  }

  function removeRole(i: number) {
    setDraft({
      ...draft(),
      roles: draft().roles.filter((_, j) => j !== i),
    });
  }

  function duplicateRole(i: number, doubleClick: boolean) {
    if (doubleClick) return;
    const roles = draft().roles;
    if (roles.length >= MAX_ROLES) return;
    const taken = new Set(roles.map((role) => role.id));
    const raw = roles[i].id;
    let suffix = "-copy";
    let id = `${raw.slice(0, ROLE_ID_MAX - suffix.length)}${suffix}`;
    for (let n = 2; taken.has(id); n++) {
      suffix = `-copy-${n}`;
      id = `${raw.slice(0, ROLE_ID_MAX - suffix.length)}${suffix}`;
    }
    setDraft({
      ...draft(),
      roles: [
        ...roles.slice(0, i + 1),
        { ...roles[i], id, skills: [...roles[i].skills] },
        ...roles.slice(i + 1),
      ],
    });
  }

  const skillIds = createMemo(() =>
    draft()
      .skills.map((skill) => skill.id)
      .filter((id) => ID_PATTERN.test(id)),
  );
  const valid = createMemo(() => {
    const team = draft();
    if (team.skills.length > MAX_SKILLS || team.roles.length > MAX_ROLES)
      return false;
    const skillIds = team.skills.map((skill) => skill.id);
    if (
      !skillIds.every((id) => ID_PATTERN.test(id)) ||
      new Set(skillIds).size !== skillIds.length
    )
      return false;
    const roleIds = team.roles.map((role) => role.id);
    if (
      !roleIds.every((id) => ID_PATTERN.test(id)) ||
      new Set(roleIds).size !== roleIds.length
    )
      return false;
    if (
      team.roles.some(
        (role) => role.provider !== "claude" && role.provider !== "codex",
      )
    )
      return false;
    const known = new Set(skillIds);
    if (team.shared.some((ref) => !known.has(ref))) return false;
    if (team.roles.some((role) => role.skills.some((ref) => !known.has(ref))))
      return false;
    return true;
  });

  return (
    <aside
      aria-label="Team settings"
      class="flex h-full w-80 max-w-full flex-col gap-3 overflow-auto border-l border-koma-border bg-koma-panel p-3 text-xs text-koma-fg"
    >
      <header class="flex items-center gap-2">
        <strong class="flex-1 truncate">Team settings</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy()}
          onClick={props.close}
        >
          Close
        </Button>
      </header>
      <label class="flex flex-col gap-1">
        Shared instructions
        <textarea
          aria-label="Shared instructions"
          class="min-h-20 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
          value={draft().instructions}
          readonly={busy()}
          onInput={(e) =>
            setDraft({ ...draft(), instructions: e.currentTarget.value })
          }
        />
      </label>
      <section class="flex flex-col gap-2 border-t border-koma-border pt-2">
        <strong>Allowed models</strong>
        <p class="text-koma-dim">Leave empty to allow any model.</p>
        <For each={models()} keyed={false}>
          {(entry, i) => (
            <div class="flex flex-wrap items-end gap-2">
              <select
                aria-label={`Allowed model ${i + 1} provider`}
                class="border border-koma-border bg-koma-bg p-2 text-xs"
                value={entry().provider}
                disabled={busy()}
                onChange={(e) =>
                  setModel(i, { provider: e.currentTarget.value })
                }
              >
                <option value="claude">claude</option>
                <option value="codex">codex</option>
              </select>
              <input
                aria-label={`Allowed model ${i + 1} name`}
                class="min-w-0 flex-1 border border-koma-border bg-koma-bg p-2 text-xs"
                value={entry().model}
                readonly={busy()}
                onInput={(e) => setModel(i, { model: e.currentTarget.value })}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy()}
                aria-label={`Remove allowed model ${i + 1}`}
                onClick={() =>
                  setDraft({
                    ...draft(),
                    models: models().filter((_, j) => j !== i),
                  })
                }
              >
                Remove
              </Button>
            </div>
          )}
        </For>
        <Show when={models().length < MAX_MODELS}>
          <Button
            size="sm"
            variant="outline"
            disabled={busy()}
            onClick={() =>
              setDraft({
                ...draft(),
                models: [...models(), { provider: "claude", model: "" }],
              })
            }
          >
            Add allowed model
          </Button>
        </Show>
        <Show when={!modelsValid()}>
          <p class="text-koma-dim" aria-live="polite">
            Each model needs a unique name: up to 64 letters, digits or . _ : /
            [ ] - and no leading dash.
          </p>
        </Show>
      </section>
      <section class="flex flex-col gap-2 border-t border-koma-border pt-2">
        <strong>Skills (optional presets)</strong>
        <label class="flex flex-col gap-1">
          Filter skills
          <input
            aria-label="Filter skills"
            class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
            value={query()}
            readonly={busy()}
            onInput={(e) => {
              setEditing(-1);
              setQuery(e.currentTarget.value);
            }}
          />
        </label>
        <Show when={noSkillMatch()}>
          <p class="text-koma-dim">No skills match "{query()}".</p>
        </Show>
        <For each={draft().skills} keyed={false}>
          {(skill, i) => (
            <Show when={skillVisible(i, skill().id, skill().text)}>
              <div class="flex flex-col gap-2 border-t border-koma-border pt-2">
                <div class="flex flex-wrap items-end gap-2">
                  <label class="flex min-w-0 flex-1 flex-col gap-1">
                    Skill {i + 1} id
                    <input
                      aria-label={`Skill ${i + 1} id`}
                      class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
                      value={skill().id}
                      readonly={busy()}
                      onFocus={() => setEditing(i)}
                      onInput={(e) => updateSkillId(i, e.currentTarget.value)}
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy()}
                    aria-label={`Remove skill ${i + 1}`}
                    onClick={() => removeSkill(i)}
                  >
                    Remove
                  </Button>
                </div>
                <label class="flex flex-col gap-1">
                  Skill {i + 1} text
                  <textarea
                    aria-label={`Skill ${i + 1} text`}
                    class="min-h-20 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
                    value={skill().text}
                    readonly={busy()}
                    onFocus={() => setEditing(i)}
                    onInput={(e) => {
                      const text = e.currentTarget.value;
                      setDraft({
                        ...draft(),
                        skills: draft().skills.map((s, j) =>
                          j === i ? { ...s, text } : s,
                        ),
                      });
                    }}
                  />
                </label>
              </div>
            </Show>
          )}
        </For>
        <Show when={draft().skills.length < MAX_SKILLS}>
          <Button
            size="sm"
            variant="outline"
            disabled={busy()}
            onClick={addSkill}
          >
            Add skill
          </Button>
        </Show>
        <Show when={props.discover}>
          <div class="flex flex-col gap-2 border-t border-koma-border pt-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy() || discovering()}
              onClick={() => void discoverSkills()}
            >
              Discover workspace skills
            </Button>
            <Show when={discoverError()}>
              <p role="alert" class="select-text text-destructive">
                {discoverError()}
              </p>
            </Show>
            <Show when={discovered().length}>
              <ul class="flex flex-col gap-2">
                <For each={discovered()}>
                  {(skill) => (
                    <Show when={matches(skill.id, skill.source)}>
                    <li class="flex flex-col gap-1 border border-koma-border p-2">
                      <div class="flex items-center gap-2">
                        <strong class="min-w-0 flex-1 truncate">
                          {skill.id}
                        </strong>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            busy() ||
                            discovering() ||
                            draftSkillIds().has(skill.id) ||
                            draft().skills.length >= MAX_SKILLS
                          }
                          aria-label={`Add ${skill.id} to draft`}
                          onClick={() => addDiscoveredSkill(skill)}
                        >
                          Add to draft
                        </Button>
                      </div>
                      <span class="truncate text-koma-dim">
                        {skill.source} · {skill.revision}
                      </span>
                      <p class="whitespace-pre-wrap break-words">
                        {skill.text}
                      </p>
                    </li>
                    </Show>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </Show>
      </section>
      <Show when={skillIds().length}>
        <section class="flex flex-col gap-1 border-t border-koma-border pt-2">
          <strong>Shared skill refs</strong>
          <For each={skillIds()} keyed={false}>
            {(id) => (
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`Shared skill ${id()}`}
                  checked={draft().shared.includes(id())}
                  disabled={busy()}
                  onChange={(e) =>
                    toggleSharedSkill(id(), e.currentTarget.checked)
                  }
                />
                {id()}
              </label>
            )}
          </For>
        </section>
      </Show>
      <section class="flex flex-col gap-2 border-t border-koma-border pt-2">
        <strong>Roles (optional presets)</strong>
        <For each={draft().roles} keyed={false}>
          {(role, i) => (
            <div class="flex flex-col gap-2 border-t border-koma-border pt-2">
              <div class="flex flex-wrap items-end gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  Role {i + 1} id
                  <input
                    aria-label={`Role ${i + 1} id`}
                    class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
                    value={role().id}
                    readonly={busy()}
                    onInput={(e) => setRole(i, { id: e.currentTarget.value })}
                  />
                </label>
                <label class="flex flex-col gap-1">
                  Provider
                  <select
                    aria-label={`Role ${i + 1} provider`}
                    class="border border-koma-border bg-koma-bg p-2 text-xs"
                    value={role().provider}
                    disabled={busy()}
                    onChange={(e) =>
                      setRole(i, { provider: e.currentTarget.value })
                    }
                  >
                    <option value="claude">claude</option>
                    <option value="codex">codex</option>
                  </select>
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy()}
                  aria-label={`Remove role ${i + 1}`}
                  onClick={() => removeRole(i)}
                >
                  Remove
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy() || draft().roles.length >= MAX_ROLES}
                  aria-label={`Duplicate role ${i + 1}`}
                  onClick={(e) => duplicateRole(i, e.detail > 1)}
                >
                  Duplicate
                </Button>
              </div>
              <label class="flex flex-col gap-1">
                Role {i + 1} instructions
                <textarea
                  aria-label={`Role ${i + 1} instructions`}
                  class="min-h-20 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
                  value={role().instructions}
                  readonly={busy()}
                  onInput={(e) =>
                    setRole(i, { instructions: e.currentTarget.value })
                  }
                />
              </label>
              <Show when={skillIds().length}>
                <div class="flex flex-col gap-1">
                  <span>Role {i + 1} skills</span>
                  <For each={skillIds()} keyed={false}>
                    {(id) => (
                      <label class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          aria-label={`Role ${i + 1} skill ${id()}`}
                          checked={role().skills.includes(id())}
                          disabled={busy()}
                          onChange={(e) =>
                            toggleRoleSkill(i, id(), e.currentTarget.checked)
                          }
                        />
                        {id()}
                      </label>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </For>
        <Show when={draft().roles.length < MAX_ROLES}>
          <Button
            size="sm"
            variant="outline"
            disabled={busy()}
            onClick={addRole}
          >
            Add role
          </Button>
        </Show>
      </section>
      <label class="flex items-center gap-2 border-t border-koma-border pt-2">
        <input
          type="checkbox"
          aria-label="Enable MCP"
          checked={draft().mcp}
          disabled={busy()}
          onChange={(e) =>
            setDraft({ ...draft(), mcp: e.currentTarget.checked })
          }
        />
        Enable MCP
      </label>
      <Show when={!valid()}>
        <p class="text-koma-dim" aria-live="polite">
          Ids use letters, digits, underscore and dash and must be unique. Skill
          refs must match a skill.
        </p>
      </Show>
      <Show when={error()}>
        <p role="alert" class="select-text text-destructive">
          {error()}
        </p>
      </Show>
      <Button
        size="sm"
        disabled={busy() || !valid() || !modelsValid()}
        onClick={() => void save()}
      >
        Save
      </Button>
    </aside>
  );
}
