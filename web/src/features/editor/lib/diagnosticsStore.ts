// Every open editor's diagnostics, by file, for the sidebar Problems panel
// and its rail badge. An editor publishes on each change of its lint state
// and clears its file when it closes.
import { createRoot, createSignal } from "solid-js";

export type DiagnosticItem = {
  severity: "error" | "warning" | "info";
  message: string;
  line: number;
  column: number;
};

export type FileDiagnostics = {
  errors: number;
  warnings: number;
  items: DiagnosticItem[];
};

const [byPath, setByPath] = createRoot(() =>
  createSignal<Readonly<Record<string, FileDiagnostics>>>({}),
);

export const diagnosticsByPath = byPath;

export function publishDiagnostics(path: string, items: DiagnosticItem[]): void {
  let errors = 0;
  let warnings = 0;
  for (const item of items) {
    if (item.severity === "error") errors++;
    else if (item.severity === "warning") warnings++;
  }
  setByPath((all) => {
    if (!items.length) {
      if (!(path in all)) return all;
      const { [path]: _, ...rest } = all;
      return rest;
    }
    return { ...all, [path]: { errors, warnings, items } };
  });
}

export function clearDiagnostics(path: string): void {
  publishDiagnostics(path, []);
}

/** Errors plus warnings across every file. */
export function problemCount(all: Readonly<Record<string, FileDiagnostics>>): number {
  let total = 0;
  for (const counts of Object.values(all)) total += counts.errors + counts.warnings;
  return total;
}
