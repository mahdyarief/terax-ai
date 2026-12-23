import { errorMessage } from "@/core/errorMessage";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";
import { invoke } from "@tauri-apps/api/core";
import { createEffect, createSignal, For, Show } from "solid-js";
import { useNarrowViewport } from "@/core/useNarrowViewport";
import { Delete02Icon, Edit02Icon } from "@hugeicons/core-free-icons";
import { Field, SettingsError } from "../form";
import { RowActions } from "../RowActions";

type ServerEntry = Record<string, unknown>;
type Servers = Record<string, ServerEntry>;
type Config = { revision: string; servers: Servers };

const PLACEHOLDER = "********";
const SECRET_KEY =
  /token|secret|password|passwd|api_key|api-key|apikey|authorization|credential/i;
const SECRET_MAPS = new Set(["env", "headers", "httpheaders"]);

export function maskServers(servers: Servers): Servers {
  const maskValue = (value: unknown): unknown => {
    if (typeof value === "string") return PLACEHOLDER;
    if (Array.isArray(value)) return value.map(maskValue);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [
          key,
          maskValue(item),
        ]),
      );
    return value;
  };
  const maskEntry = (entry: ServerEntry): ServerEntry =>
    Object.fromEntries(
      Object.entries(entry).map(([key, value]) => {
        if (typeof value === "string" && SECRET_KEY.test(key))
          return [key, PLACEHOLDER];
        if (
          SECRET_MAPS.has(key.toLowerCase()) &&
          value &&
          typeof value === "object"
        )
          return [key, maskValue(value)];
        return [key, value];
      }),
    );
  return Object.fromEntries(
    Object.entries(servers).map(([name, entry]) => [name, maskEntry(entry)]),
  );
}

function parseServers(text: string): Servers | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return `Invalid JSON: ${errorMessage(error)}`;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return "Servers must be a JSON object keyed by server name.";
  for (const [name, entry] of Object.entries(parsed)) {
    if (!name.trim()) return "Server names must not be empty.";
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return `Server "${name}" must be an object.`;
  }
  return parsed as Servers;
}

function pretty(servers: Servers) {
  return JSON.stringify(servers, null, 2);
}

function sameServers(a: Servers, b: Servers) {
  return pretty(a) === pretty(b);
}

type Change = {
  kind: "added" | "removed" | "changed";
  name: string;
  detail: string;
};

function diffServers(before: Servers, after: Servers): Change[] {
  const maskedBefore = maskServers(before);
  const maskedAfter = maskServers(after);
  const names = Array.from(
    new Set([...Object.keys(maskedBefore), ...Object.keys(maskedAfter)]),
  ).sort();
  const changes: Change[] = [];
  for (const name of names) {
    const old = maskedBefore[name];
    const next = maskedAfter[name];
    if (!old)
      changes.push({ kind: "added", name, detail: pretty({ [name]: next }) });
    else if (!next)
      changes.push({ kind: "removed", name, detail: pretty({ [name]: old }) });
    else if (!sameServers({ [name]: old }, { [name]: next }))
      changes.push({
        kind: "changed",
        name,
        detail: `${pretty({ [name]: old })}\n->\n${pretty({ [name]: next })}`,
      });
  }
  return changes;
}

function argsText(entry: ServerEntry): string {
  const args = entry.args;
  return Array.isArray(args)
    ? args.filter((a) => typeof a === "string").join("\n")
    : "";
}

function envText(entry: ServerEntry): string {
  const env = entry.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return "";
  return Object.entries(env as Record<string, unknown>)
    .filter(([, value]) => typeof value === "string")
    .map(([key, value]) => `${key}=${value as string}`)
    .join("\n");
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1);
  }
  return env;
}

export function McpManager(props: { root: string }) {
  const [servers, setServers] = createSignal<Servers>({});
  const [baseline, setBaseline] = createSignal<Servers>({});
  const [revision, setRevision] = createSignal("");
  const [json, setJson] = createSignal("{}");
  const [jsonError, setJsonError] = createSignal("");
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal("");
  const [reviewed, setReviewed] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [stale, setStale] = createSignal(false);
  const [newName, setNewName] = createSignal("");
  // Few people need this part: it opens by itself only with something to show.
  const [open, setOpen] = createSignal(false);
  // At phone width a server is one row; its fields open from the row's menu.
  const narrow = useNarrowViewport();
  const [editing, setEditing] = createSignal<string>();
  let generation = 0;

  async function load(root: string) {
    const current = ++generation;
    setLoading(true);
    setError("");
    setStale(false);
    setReviewed(false);
    setServers({});
    setBaseline({});
    setRevision("");
    setJson("{}");
    setJsonError("");
    setSaving(false);
    setNewName("");
    try {
      const config = await invoke<Config>("mcp_config_read", { root });
      if (current !== generation) return;
      setRevision(config.revision);
      setServers(config.servers);
      setBaseline(config.servers);
      setJson(pretty(config.servers));
      if (Object.keys(config.servers).length) setOpen(true);
    } catch (e) {
      if (current !== generation) return;
      setError(errorMessage(e));
      setOpen(true);
    } finally {
      if (current === generation) setLoading(false);
    }
  }

  createEffect(
    () => props.root,
    (root) => {
      void load(root);
    },
  );

  function update(next: Servers) {
    setServers(next);
    setJson(pretty(next));
    setJsonError("");
    setReviewed(false);
  }

  function editServer(
    name: string,
    patch: ServerEntry,
    removeKeys: string[] = [],
  ) {
    const current = { ...servers() };
    const entry = { ...(current[name] ?? {}) };
    for (const key of removeKeys) delete entry[key];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete entry[key];
      else entry[key] = value;
    }
    current[name] = entry;
    update(current);
  }

  function onJsonInput(text: string) {
    setJson(text);
    setReviewed(false);
    const parsed = parseServers(text);
    if (typeof parsed === "string") {
      setJsonError(parsed);
      return;
    }
    setJsonError("");
    setServers(parsed);
  }

  function addServer() {
    const name = newName().trim();
    if (!name || servers()[name]) return;
    update({ ...servers(), [name]: { command: "" } });
    setNewName("");
    setEditing(name);
  }

  function removeServer(name: string) {
    const current = { ...servers() };
    delete current[name];
    update(current);
  }

  const dirty = () => !sameServers(servers(), baseline());
  const canReview = () =>
    !loading() && !saving() && !stale() && !jsonError() && dirty();
  const canApply = () => canReview() && reviewed();

  function review() {
    if (!canReview()) return;
    setReviewed(true);
  }

  async function apply() {
    if (!canApply()) return;
    const current = generation;
    const root = props.root;
    setSaving(true);
    setError("");
    try {
      const saved = await invoke<Config>("mcp_config_save", {
        root,
        revision: revision(),
        servers: servers(),
      });
      if (current !== generation) return;
      setRevision(saved.revision);
      setBaseline(saved.servers);
      setServers(saved.servers);
      setJson(pretty(saved.servers));
      setJsonError("");
      setReviewed(false);
      setStale(false);
    } catch (e) {
      if (current !== generation) return;
      const message = errorMessage(e);
      setError(message);
      if (/stale revision/i.test(message)) setStale(true);
    } finally {
      if (current === generation) setSaving(false);
    }
  }

  const serverNames = () => Object.keys(servers()).sort();
  const changes = () => diffServers(baseline(), servers());

  return (
    <section aria-label="MCP manager" class="text-xs select-text">
      <details open={open()} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary class="cursor-pointer px-3 py-2.5 select-none">
          <h2 class="inline text-xs font-medium">
            MCP servers for this project
          </h2>
          <p class="mt-0.5 text-[11px] text-muted-foreground">
            For Claude Code. Terax's own agents are connected without this.
          </p>
        </summary>
        <div class="flex min-w-0 flex-col gap-3 px-3 pb-3">
          <p class="text-[11px] text-muted-foreground">
            Edits <code class="font-mono">.mcp.json</code> in{" "}
            <code class="font-mono break-all">{props.root}</code>. Saving starts
            no server.
          </p>

          <Show when={loading()}>
            <p class="text-muted-foreground">Loading configuration...</p>
          </Show>
          <SettingsError message={error()} />
          <Show when={stale()}>
            <div class="flex flex-wrap items-center gap-2">
              <p role="status">
                The configuration changed on disk. Reload before applying.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void load(props.root)}
              >
                Reload
              </Button>
            </div>
          </Show>

          <Show when={!loading()}>
            <div class="flex items-end gap-2">
              <Field label="New server name" class="min-w-0 flex-1">
                <Input
                  value={newName()}
                  onInput={(event) => setNewName(event.currentTarget.value)}
                />
              </Field>
              <Button
                type="button"
                variant="outline"
                onClick={addServer}
                disabled={!newName().trim()}
              >
                Add server
              </Button>
            </div>

            <For each={serverNames()}>
              {(name) => {
                const entry = () => servers()[name] ?? {};
                const fields = () => (
                  <>
                    <Field label="Command">
                      <Input
                        class="font-mono"
                        value={
                          typeof entry().command === "string"
                            ? (entry().command as string)
                            : ""
                        }
                        onChange={(event) =>
                          editServer(
                            name,
                            { command: event.currentTarget.value },
                            event.currentTarget.value ? [] : ["command"],
                          )
                        }
                      />
                    </Field>
                    <Field label="URL">
                      <Input
                        class="font-mono"
                        value={
                          typeof entry().url === "string"
                            ? (entry().url as string)
                            : ""
                        }
                        onChange={(event) =>
                          editServer(
                            name,
                            { url: event.currentTarget.value },
                            event.currentTarget.value ? [] : ["url"],
                          )
                        }
                      />
                    </Field>
                    <Field label="Arguments (one per line)">
                      <Textarea
                        class="font-mono"
                        value={argsText(entry())}
                        onChange={(event) => {
                          const lines = event.currentTarget.value
                            .split("\n")
                            .map((line) => line.trim())
                            .filter(Boolean);
                          editServer(
                            name,
                            { args: lines.length ? lines : undefined },
                            lines.length ? [] : ["args"],
                          );
                        }}
                      />
                    </Field>
                    <Field label="Environment (KEY=VALUE per line)">
                      <Textarea
                        class="font-mono"
                        value={envText(entry())}
                        onChange={(event) => {
                          const env = parseEnv(event.currentTarget.value);
                          editServer(
                            name,
                            { env: Object.keys(env).length ? env : undefined },
                            Object.keys(env).length ? [] : ["env"],
                          );
                        }}
                      />
                    </Field>
                  </>
                );
                const summary = () =>
                  [entry().command, entry().url].find(
                    (value) => typeof value === "string" && value,
                  ) as string | undefined;
                const open = () => editing() === name;
                return (
                  <Show
                    when={narrow()}
                    fallback={
                      <fieldset class="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 px-3 pt-1 pb-3">
                        <legend class="max-w-full px-1 font-medium break-all">
                          {name}
                        </legend>
                        {fields()}
                        <Button
                          type="button"
                          variant="destructive"
                          class="self-end"
                          aria-label={`Remove ${name}`}
                          onClick={() => removeServer(name)}
                        >
                          Remove
                        </Button>
                      </fieldset>
                    }
                  >
                    <div class="flex flex-col gap-2 rounded-md border border-border/60 px-3 py-2">
                      <div class="flex items-center gap-2">
                        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span class="font-medium break-all">{name}</span>
                          <code class="truncate font-mono text-[11px] text-muted-foreground">
                            {summary() ?? "No command yet"}
                          </code>
                        </div>
                        <RowActions
                          label={name}
                          actions={[
                            {
                              label: open() ? "Close" : "Edit",
                              icon: Edit02Icon,
                              select: () =>
                                setEditing(open() ? undefined : name),
                            },
                            {
                              label: "Remove",
                              icon: Delete02Icon,
                              destructive: true,
                              select: () => removeServer(name),
                            },
                          ]}
                        />
                      </div>
                      <Show when={open()}>{fields()}</Show>
                    </div>
                  </Show>
                );
              }}
            </For>

            <Field label="JSON">
              <Textarea
                class="max-h-80 font-mono"
                aria-label="Servers JSON"
                value={json()}
                onInput={(event) => onJsonInput(event.currentTarget.value)}
              />
            </Field>
            <SettingsError message={jsonError()} />

            <div class="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={review}
                disabled={!canReview()}
              >
                Review changes
              </Button>
              <Show when={reviewed()}>
                <fieldset
                  aria-label="Change review"
                  class="min-w-0 basis-full rounded-md border border-border/60 bg-muted/30 p-3"
                >
                  <h3 class="mb-2 font-medium">Review changes</h3>
                  <Show when={changes().length} fallback={<p>No changes.</p>}>
                    <ul class="flex flex-col gap-3">
                      <For each={changes()}>
                        {(change) => (
                          <li class="flex flex-col gap-1">
                            <strong class="font-medium break-all">
                              {change.kind === "added"
                                ? "Add"
                                : change.kind === "removed"
                                  ? "Remove"
                                  : "Change"}{" "}
                              {change.name}
                            </strong>
                            <pre class="font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-muted-foreground">
                              {change.detail}
                            </pre>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                </fieldset>
              </Show>
              <Button
                type="button"
                onClick={() => void apply()}
                disabled={!canApply()}
              >
                {saving() ? "Applying..." : "Apply changes"}
              </Button>
            </div>
          </Show>
        </div>
      </details>
    </section>
  );
}

export default McpManager;
