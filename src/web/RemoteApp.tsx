import { SPACE_COLORS, spaceInitial } from "@/modules/spaces/lib/spaceColor";
import { useEffect, useMemo, useRef, useState } from "react";
import { requestTabAction, type Device, type Grant } from "./api";
import {
  activePane,
  panes,
  useTabsSnapshot,
  type RemotePane,
  type RemoteTab,
} from "./tabs";
import { RemoteTerminal } from "./terminal/RemoteTerminal";

const STATE_LABEL: Record<string, string> = {
  working: "running",
  attention: "waiting",
  finished: "done",
  idle: "idle",
};

const STATE_COLOR: Record<string, string> = {
  working: "bg-emerald-500",
  attention: "bg-amber-500",
  finished: "bg-sky-500",
  idle: "bg-muted-foreground",
};

export type Group = {
  key: string;
  /** The space's name, or its workspace for a window that sent none. */
  label: string;
  /** Where the space's terminals run (Local, an SSH host, WSL). */
  workspace: string;
  /** The window hosting the space: the desktop, or a browser's /app. */
  host: "desktop" | "browser";
  spaceId?: string;
  /** The space's palette colour, as the app shows it. */
  color?: number;
  tabs: RemoteTab[];
};

/** The space's own colour, or one picked from its key so spaces still differ. */
export function groupAccent(group: Pick<Group, "key" | "color">): string {
  if (group.color != null && SPACE_COLORS[group.color]) {
    return SPACE_COLORS[group.color];
  }
  let hash = 0;
  for (const ch of group.key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return SPACE_COLORS[hash % SPACE_COLORS.length];
}

/** The tabs whose agent is waiting on a person. */
export function waitingTabs(tabs: readonly RemoteTab[]): RemoteTab[] {
  return tabs.filter((tab) => tab.agent?.state === "attention");
}

export function attentionCount(tabs: readonly RemoteTab[]): number {
  return waitingTabs(tabs).length;
}

/** Tabs that started waiting between two snapshots, so one is not notified twice. */
export function newlyWaiting(
  previous: readonly RemoteTab[],
  next: readonly RemoteTab[],
): RemoteTab[] {
  const before = new Map(previous.map((tab) => [tabKey(tab), tab.agent?.state]));
  return next.filter(
    (tab) =>
      tab.agent?.state === "attention" &&
      before.get(tabKey(tab)) !== "attention",
  );
}

/**
 * The notification API needs a secure context: over plain HTTP on a Tailscale
 * address it does not exist, so the toggle is hidden there.
 */
export function notificationsSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "Notification" in window
  );
}

/** Groups whose tabs match a case-insensitive title, space or folder query. */
export function filterGroups(
  groups: readonly Group[],
  query: string,
): Group[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      tabs: group.tabs.filter((tab) =>
        [tab.title, group.label, tab.cwd ?? ""].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      ),
    }))
    .filter((group) => group.tabs.length > 0);
}

/** Tabs of every window, grouped by space; groups with a waiting agent first. */
export function groupBySpace(tabs: readonly RemoteTab[]): Group[] {
  const groups = new Map<string, Group>();
  for (const tab of tabs) {
    const workspace = tab.workspace?.label ?? "Local";
    const key = tab.spaceId ?? `${tab.window}:${tab.workspace?.key ?? "local"}`;
    const group = groups.get(key) ?? {
      key,
      label: tab.spaceName || workspace,
      workspace,
      host: tab.window.startsWith("remote-") ? "browser" : "desktop",
      spaceId: tab.spaceId,
      color: tab.spaceColor,
      tabs: [],
    };
    group.tabs.push(tab);
    groups.set(key, group);
  }
  const waitingFirst = (group: Group) =>
    group.tabs.some((tab) => tab.agent?.state === "attention") ? 0 : 1;
  return [...groups.values()].sort(
    (left, right) =>
      waitingFirst(left) - waitingFirst(right) ||
      left.label.localeCompare(right.label),
  );
}

/** The last two folders of `cwd`, enough to tell tabs apart in a narrow list. */
export function shortCwd(cwd: string | undefined): string | null {
  if (!cwd) return null;
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join("/")}`;
}

/** A tab whose agent is working or waiting on a person: closing it loses work. */
export function needsCloseConfirm(tab: RemoteTab): boolean {
  return tab.agent?.state === "working" || tab.agent?.state === "attention";
}

/**
 * Where selection is kept: a tab's space survives App -> Monitor, Bring back
 * and a rescue, but its window and often its id do not.
 */
export function tabKey(tab: RemoteTab): string {
  return tab.spaceId ? `${tab.spaceId}:${tab.id}` : `${tab.window}:${tab.id}`;
}

/** The selected tab, or its space's first tab when its id changed too. */
export function pickCurrent(
  tabs: readonly RemoteTab[],
  selectedKey: string | null,
): RemoteTab | null {
  if (selectedKey) {
    const exact = tabs.find((tab) => tabKey(tab) === selectedKey);
    if (exact) return exact;
    const separator = selectedKey.indexOf(":");
    const space = separator === -1 ? "" : selectedKey.slice(0, separator);
    const inSpace = tabs.find((tab) => tab.spaceId === space);
    if (inSpace) return inSpace;
  }
  return tabs[0] ?? null;
}

const SELECTION_KEY = "terax.monitor.selection";

function readSelection(): string | null {
  try {
    return localStorage.getItem(SELECTION_KEY);
  } catch {
    return null;
  }
}

const COLLAPSED_KEY = "terax.monitor.collapsed";

function readCollapsed(): Set<string> {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(COLLAPSED_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((key): key is string => typeof key === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function saveCollapsed(keys: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
  } catch {
    // A browser that refuses storage only forgets folded spaces on reload.
  }
}

const FIT_KEY = "terax.monitor.fit";

function readFit(): boolean {
  try {
    return localStorage.getItem(FIT_KEY) === "1";
  } catch {
    return false;
  }
}

function saveFit(on: boolean): void {
  try {
    localStorage.setItem(FIT_KEY, on ? "1" : "0");
  } catch {
    // A browser that refuses storage only forgets the choice on reload.
  }
}

function saveSelection(key: string): void {
  try {
    localStorage.setItem(SELECTION_KEY, key);
  } catch {
    // A browser that refuses storage only loses the reload convenience.
  }
}

function AgentChip({ tab }: { tab: RemoteTab }) {
  if (!tab.agent?.state) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
      <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3">
        <path
          d="M8 1l1.7 4.3L14 7l-4.3 1.7L8 13 6.3 8.7 2 7l4.3-1.7z"
          fill="currentColor"
          opacity="0.7"
        />
      </svg>
      <span
        className={`size-1.5 rounded-full ${STATE_COLOR[tab.agent.state] ?? STATE_COLOR.idle}`}
      />
      {tab.agent.kind ?? "agent"} {STATE_LABEL[tab.agent.state] ?? ""}
    </span>
  );
}

/** The folder, panes and mode under a tab's title. */
function TabDetails({ tab }: { tab: RemoteTab }) {
  const cwd = shortCwd(tab.cwd);
  const paneCount = panes(tab).length;
  const parts = [
    cwd,
    paneCount > 1 ? `${paneCount} panes` : null,
    tab.mode === "blocks" ? "blocks" : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <span
      className="truncate text-[10px] text-muted-foreground"
      title={tab.cwd}
    >
      {parts.join(" · ")}
    </span>
  );
}

/** One row of the list. Pure: whether it asks first is the wrapper's state. */
export function TabRow({
  tab,
  active,
  confirming,
  onSelect,
  onAskClose,
  onClose,
  onCancel,
}: {
  tab: RemoteTab;
  active: boolean;
  confirming: boolean;
  onSelect: () => void;
  /** The ×: asks, or closes at once for an idle tab. */
  onAskClose: (() => void) | null;
  /** The confirmed Close. */
  onClose: (() => void) | null;
  onCancel: () => void;
}) {
  return (
    <div
      className={`flex w-full items-stretch gap-2 rounded pr-1 text-xs ${
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{tab.title}</span>
          <TabDetails tab={tab} />
        </span>
        <AgentChip tab={tab} />
      </button>
      {onAskClose ? (
        confirming ? (
          <span className="flex shrink-0 items-center gap-0.5 text-[10px]">
            <span className="pr-0.5 text-muted-foreground">Close?</span>
            <button
              type="button"
              onClick={onClose ?? onCancel}
              aria-label={`Close ${tab.title}`}
              data-remote-touch-target=""
              className="rounded px-1.5 font-medium text-destructive hover:bg-background"
            >
              Close
            </button>
            <button
              type="button"
              onClick={onCancel}
              data-remote-touch-target=""
              className="rounded px-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
            >
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={onAskClose}
            aria-label={`Close ${tab.title}`}
            data-remote-touch-target=""
            className="rounded px-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
          >
            ×
          </button>
        )
      ) : null}
    </div>
  );
}

/** The row with its own confirm step: the list stays as it was. */
function TabButton({
  tab,
  active,
  onSelect,
  onClose,
}: {
  tab: RemoteTab;
  active: boolean;
  onSelect: () => void;
  onClose: (() => void) | null;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <TabRow
      tab={tab}
      active={active}
      confirming={confirming}
      onSelect={() => {
        setConfirming(false);
        onSelect();
      }}
      onAskClose={
        onClose
          ? () => {
              if (needsCloseConfirm(tab)) setConfirming(true);
              else onClose();
            }
          : null
      }
      onClose={onClose}
      onCancel={() => setConfirming(false)}
    />
  );
}

function TabList({
  groups,
  currentKey,
  onSelect,
  onClose,
  onNew,
}: {
  groups: Group[];
  currentKey: string | null;
  onSelect: (tab: RemoteTab) => void;
  onClose: ((tab: RemoteTab) => void) | null;
  onNew: ((group: Group) => void) | null;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      saveCollapsed(next);
      return next;
    });
  return (
    <div className="flex flex-col gap-3 p-2">
      {groups.map((group) => {
        const accent = groupAccent(group);
        const open = !collapsed.has(group.key);
        return (
          <section key={group.key}>
            <div className="flex items-start gap-1 px-1 pb-1">
              <button
                type="button"
                onClick={() => toggle(group.key)}
                aria-expanded={open}
                className="flex min-w-0 flex-1 items-start gap-1.5 rounded px-1 py-0.5 text-left hover:bg-accent"
              >
                <span
                  aria-hidden="true"
                  className={`mt-1 w-2 shrink-0 text-[9px] text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
                >
                  ▶
                </span>
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-[5px] text-[10px] font-semibold"
                  style={{
                    color: accent,
                    backgroundColor: `color-mix(in oklch, ${accent} 16%, transparent)`,
                    boxShadow: `inset 0 0 0 1px color-mix(in oklch, ${accent} 35%, transparent)`,
                  }}
                >
                  {spaceInitial(group.label)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-xs font-semibold">
                    {attentionCount(group.tabs) > 0 ? (
                      <span
                        aria-hidden="true"
                        className="terax-attention-pulse size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                    ) : null}
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {[
                      group.label === group.workspace ? null : group.workspace,
                      group.host === "browser"
                        ? "in a browser"
                        : "on the desktop",
                      `${group.tabs.length} ${group.tabs.length === 1 ? "tab" : "tabs"}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </button>
              {onNew ? (
                <button
                  type="button"
                  onClick={() => onNew(group)}
                  aria-label={`New terminal in ${group.label}`}
                  className="rounded px-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  +
                </button>
              ) : null}
            </div>
            {open ? (
              <ul
                className="ml-3 flex flex-col gap-0.5 border-l-2 pl-1"
                style={{
                  borderColor: `color-mix(in oklch, ${accent} 45%, transparent)`,
                }}
              >
                {group.tabs.map((tab) => (
                  <li key={`${tab.window}:${tab.id}`}>
                    <TabButton
                      tab={tab}
                      active={tabKey(tab) === currentKey}
                      onSelect={() => onSelect(tab)}
                      onClose={onClose ? () => onClose(tab) : null}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function PanePicker({
  list,
  selected,
  onSelect,
}: {
  list: RemotePane[];
  selected: number | null;
  onSelect: (pane: RemotePane) => void;
}) {
  if (list.length < 2) return null;
  return (
    <div className="absolute inset-x-0 top-0 z-10 flex justify-center gap-1 p-1">
      {list.map((pane, index) => (
        <button
          key={pane.leafId}
          type="button"
          onClick={() => onSelect(pane)}
          className={`rounded-full px-2 py-0.5 text-[10px] ${
            pane.leafId === selected
              ? "bg-primary text-primary-foreground"
              : "bg-black/60 text-white"
          }`}
        >
          pane {index + 1}
        </button>
      ))}
    </div>
  );
}

/**
 * The paired view: every window's tabs, grouped by space, and the selected
 * terminal. On a phone the list is a drawer.
 */
/**
 * The monitor is the light view; a device with full app access can switch.
 * The pill matches the app's own ModeSwitcher, so the same control sits in
 * the same corner on both pages.
 */
export function MonitorAppSwitch({ grant }: { grant: Grant }) {
  const [hint, setHint] = useState(false);
  return (
    <nav
      aria-label="View"
      className="relative flex shrink-0 items-center rounded-full bg-muted/60 p-0.5 text-[11px]"
    >
      <span
        aria-current="page"
        className="rounded-full bg-background px-2 py-0.5 font-medium text-foreground shadow-xs"
      >
        Monitor
      </span>
      {grant.app ? (
        <a
          href="/app/"
          className="rounded-full px-2 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
        >
          App
        </a>
      ) : (
        <button
          type="button"
          aria-disabled="true"
          aria-expanded={hint}
          title="Allow App for this device on the desktop"
          onClick={() => setHint((open) => !open)}
          className="rounded-full px-2 py-0.5 text-muted-foreground/60"
        >
          App
        </button>
      )}
      {hint ? (
        <span
          role="status"
          className="absolute top-full right-0 z-20 mt-1 max-w-56 rounded-md border bg-card px-2 py-1 text-[10px] whitespace-normal text-muted-foreground shadow-sm"
        >
          Allow App for this device on the desktop.
        </span>
      ) : null}
    </nav>
  );
}

export default function RemoteApp({ device }: { device: Device }) {
  const { snapshot, status } = useTabsSnapshot();
  const [selectedKey, setSelectedKey] = useState<string | null>(readSelection);
  const [leafByTab, setLeafByTab] = useState<Record<string, number>>({});
  const [drawer, setDrawer] = useState(false);
  const [typing, setTyping] = useState(false);
  /** Off by default: a page must ask before it takes the shell's one size. */
  const [fit, setFit] = useState(readFit);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [notifyOn, setNotifyOn] = useState(false);
  const [notifyBlocked, setNotifyBlocked] = useState(false);
  const previousTabs = useRef<readonly RemoteTab[]>([]);
  const manageTabs = device.grant.tabs;

  const act = (action: Parameters<typeof requestTabAction>[0]) => {
    setActionError(null);
    void requestTabAction(action).catch((error: unknown) => {
      setActionError(error instanceof Error ? error.message : String(error));
    });
  };

  const groups = useMemo(
    () =>
      groupBySpace(
        (snapshot?.tabs ?? []).filter(
          (tab) => tab.kind === "terminal" && panes(tab).length > 0,
        ),
      ),
    [snapshot],
  );
  const terminals = useMemo(
    () => groups.flatMap((group) => group.tabs),
    [groups],
  );
  const current = pickCurrent(terminals, selectedKey);
  const key = current ? tabKey(current) : null;
  const pane =
    (current &&
      panes(current).find(
        (candidate) => candidate.leafId === leafByTab[key ?? ""],
      )) ||
    (current ? activePane(current) : null);
  const ptyId = pane?.ptyId ?? null;
  const waiting = waitingTabs(terminals);
  const waitingElsewhere = waiting.some((tab) => tabKey(tab) !== key);
  const filtered = useMemo(() => filterGroups(groups, query), [groups, query]);

  const select = (tab: RemoteTab) => {
    const next = tabKey(tab);
    setSelectedKey(next);
    saveSelection(next);
    setDrawer(false);
  };

  // A background browser tab shows how many agents are waiting.
  useEffect(() => {
    document.title = waiting.length > 0 ? `(${waiting.length}) Terax` : "Terax";
  }, [waiting.length]);

  // One notification per agent that starts waiting, never per snapshot.
  useEffect(() => {
    const next = snapshot?.tabs ?? [];
    const fresh = newlyWaiting(previousTabs.current, next);
    previousTabs.current = next;
    if (
      !notifyOn ||
      !notificationsSupported() ||
      document.visibilityState !== "hidden"
    ) {
      return;
    }
    for (const tab of fresh) {
      try {
        new Notification(tab.title, {
          body: `${tab.spaceName ?? "A space"} needs you`,
          tag: tabKey(tab),
        });
      } catch {
        // Refused: the in-page pill and the title still say it is waiting.
      }
    }
  }, [snapshot, notifyOn]);

  const toggleNotifications = async () => {
    if (notifyOn) {
      setNotifyOn(false);
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission === "granted") setNotifyOn(true);
      else setNotifyBlocked(true);
    } catch {
      setNotifyBlocked(true);
    }
  };

  // An error is a transient banner, not a state a later action must clear.
  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 6_000);
    return () => clearTimeout(timer);
  }, [actionError]);

  const list = (
    <>
      {terminals.length > 8 ? (
        <div className="p-2 pb-0">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter tabs"
            aria-label="Filter tabs"
            className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
          />
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <p className="p-3 text-xs text-muted-foreground">No match</p>
      ) : (
        <TabList
          groups={filtered}
          currentKey={key}
          onSelect={select}
          onClose={
            manageTabs
              ? (tab) =>
                  act({ action: "close", window: tab.window, tabId: tab.id })
              : null
          }
          onNew={
            manageTabs
              ? (group) => {
                  if (group.spaceId) {
                    act({
                      action: "new",
                      spaceId: group.spaceId,
                      mode: "terminal",
                    });
                  }
                }
              : null
          }
        />
      )}
    </>
  );

  return (
    <main className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header
        className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2"
        style={{
          paddingTop: "max(0.5rem, env(safe-area-inset-top))",
          paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
        }}
      >
        <button
          type="button"
          onClick={() => setDrawer((open) => !open)}
          className="rounded px-2 py-1 text-xs hover:bg-accent md:hidden"
          aria-expanded={drawer}
        >
          Tabs
        </button>
        <span
          role="status"
          aria-label={`Connection: ${status}`}
          title={`Connection: ${status}`}
          className={`size-1.5 shrink-0 rounded-full ${
            status === "live" ? "bg-emerald-500" : "animate-pulse bg-amber-500"
          }`}
        />
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {current?.spaceName ? (
            <span className="font-normal text-muted-foreground">
              {current.spaceName} /{" "}
            </span>
          ) : null}
          {current?.title ?? "Terax Remote"}
        </h1>
        {waitingElsewhere ? (
          <button
            type="button"
            onClick={() => {
              const first = waiting.find((tab) => tabKey(tab) !== key);
              if (first) select(first);
            }}
            className="terax-attention-pulse shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700"
          >
            {waiting.length} waiting
          </button>
        ) : null}
        <MonitorAppSwitch grant={device.grant} />
        {device.grant.input ? (
          <button
            type="button"
            title="Resize the terminal to this screen. Other views of it follow."
            onClick={() =>
              setFit((on) => {
                saveFit(!on);
                return !on;
              })
            }
            aria-pressed={fit}
            className={`shrink-0 rounded px-2 py-1 text-xs ${
              fit ? "bg-primary text-primary-foreground" : "hover:bg-accent"
            }`}
          >
            Fit
          </button>
        ) : null}
        {device.grant.input ? (
          <button
            type="button"
            onClick={() => setTyping((on) => !on)}
            disabled={status !== "live"}
            aria-pressed={typing}
            className={`shrink-0 rounded px-2 py-1 text-xs ${
              typing ? "bg-primary text-primary-foreground" : "hover:bg-accent"
            } disabled:opacity-50`}
          >
            {typing ? "Typing" : "Type"}
          </button>
        ) : null}
        <span className="hidden max-w-40 shrink-0 truncate text-xs text-muted-foreground sm:inline">
          {device.name}
        </span>
      </header>

      {actionError ? (
        <p
          role="alert"
          className="flex items-center gap-2 bg-destructive/10 px-3 py-1 text-xs text-destructive"
        >
          <span className="min-w-0 flex-1">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="shrink-0 px-1"
          >
            ×
          </button>
        </p>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <nav className="hidden w-56 shrink-0 overflow-y-auto border-r border-border md:block">
          {groups.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">
              {status === "live"
                ? "No terminal tabs are open on the desktop."
                : "Looking for terminals…"}
            </p>
          ) : (
            list
          )}
        </nav>

        {drawer ? (
          <div className="absolute inset-0 z-20 flex md:hidden">
            <div
              className="w-[85vw] max-w-72 overflow-y-auto border-r border-border bg-card"
              style={{
                paddingLeft: "env(safe-area-inset-left)",
              }}
            >
              <p className="truncate border-b border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
                {device.name}
              </p>
              {notificationsSupported() ? (
                <button
                  type="button"
                  onClick={toggleNotifications}
                  aria-pressed={notifyOn}
                  className="w-full border-b border-border/60 px-3 py-2 text-left text-[11px] text-muted-foreground hover:bg-accent"
                >
                  Notify me when an agent waits: {notifyOn ? "On" : "Off"}
                </button>
              ) : (
                <p className="border-b border-border/60 px-3 py-2 text-[10px] text-muted-foreground">
                  Turn on HTTPS in Settings → Remote for notifications.
                </p>
              )}
              {notifyBlocked ? (
                <p
                  role="status"
                  className="px-3 py-1 text-[10px] text-amber-600"
                >
                  The browser blocked notifications.
                </p>
              ) : null}
              {groups.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">
                  No terminal tabs yet.
                </p>
              ) : (
                list
              )}
            </div>
            <button
              type="button"
              aria-label="Close tabs"
              onClick={() => setDrawer(false)}
              className="flex-1 bg-black/40"
            />
          </div>
        ) : null}

        <section className="relative min-h-0 min-w-0 flex-1">
          <PanePicker
            list={current ? panes(current) : []}
            selected={pane?.leafId ?? null}
            onSelect={(next) => {
              if (key) setLeafByTab((map) => ({ ...map, [key]: next.leafId }));
            }}
          />
          {ptyId !== null && current ? (
            <RemoteTerminal
              ptyId={ptyId}
              blocks={current.mode === "blocks"}
              typing={typing && device.grant.input}
              canResize={fit && device.grant.input}
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              {status === "live"
                ? "This tab has no live terminal yet."
                : "Connecting to Terax…"}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
