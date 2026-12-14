// Frozen Phase 3 integration contracts (brief §Frozen interfaces).
// Type-only surface shared by feature workers and the App.tsx composer.
// Rust/Specta remains the source of the generated wire types in
// `@/core/bindings`; this module only names the contexts and ports the
// integrator supplies at integration boundaries.
import type { Stamp, WorkspaceEnv } from "@/core/commands";
import type { ReviewTicket } from "@/features/markdown/lib/reviewTicket";

export type { Stamp, WorkspaceEnv, ReviewTicket };

export type Context = {
  spaceId: string;
  tabId: number | null;
  root: string | null;
  workspace: WorkspaceEnv;
  stamp: Stamp;
  documentId: string;
  connectionGeneration: string | null;
};

export type FeaturePorts = {
  pickFolder(ctx: Context): Promise<string | null>;
  changeRoot(ctx: Context, path: string): Promise<void>;
  openTerminal(
    ctx: Context,
    opts: { cwd: string | null; shell: string | null; blocks: boolean },
  ): Promise<void>;
  saveExport(ctx: Context, path: string, data: Uint8Array): Promise<string>;
  pasteImage(ctx: Context): Promise<string | null>;
  copyText(text: string): Promise<boolean>;
  reportError(error: unknown): void;
  decide(ticket: ReviewTicket, approved: boolean): Promise<void>;
};
