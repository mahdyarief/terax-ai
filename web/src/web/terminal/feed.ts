/**
 * The SSE messages a remote terminal receives, applied to a Ghostty model.
 * Ported from React feed.ts. The server sends a snapshot after `meta` on a
 * fresh connection, and only events after the browser's Last-Event-ID on a
 * reconnect. Reset only on an explicit snapshot (new baseline); replayed
 * events never trigger replies — the model is created without an onReply
 * sink, and `suppressingReplies` gates any reply path during replay.
 */

export type Rgb = readonly [number, number, number];

export type RemoteTheme = {
  readonly foreground: Rgb;
  readonly background: Rgb;
  readonly cursor: Rgb;
  readonly palette: readonly Rgb[];
};

export type MetaMessage = {
  readonly cols: number;
  readonly rows: number;
  readonly truncated: boolean;
  readonly theme: RemoteTheme | null;
};

/** The part of the Ghostty model a feed touches. */
export type FeedTerminal = {
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  clear(): void;
};

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) {
    bytes[at] = binary.charCodeAt(at);
  }
  return bytes;
}

export class RemoteTerminalFeed {
  cols = 80;
  rows = 24;
  truncated = false;
  theme: RemoteTheme | null = null;
  /** The replay sequence of the last applied event. */
  sequence = 0;
  exited: { code: number } | null = null;
  /**
   * True while a snapshot/replay batch is being applied. Callers gate
   * terminal replies (e.g. device-attribute answers) on this, so replayed
   * output never sends a reply the live PTY would misread.
   */
  replaying = false;

  constructor(private readonly terminal: FeedTerminal) {}

  meta(message: MetaMessage): void {
    const resized = message.cols !== this.cols || message.rows !== this.rows;
    this.cols = message.cols;
    this.rows = message.rows;
    this.truncated = message.truncated;
    this.theme = message.theme;
    if (resized) this.terminal.resize(this.cols, this.rows);
  }

  /** A full rebuild: the log no longer reaches back to where this viewer was. */
  snapshot(id: string | null, data: string): void {
    this.replaying = true;
    try {
      this.terminal.clear();
      this.terminal.write(decodeBase64(data));
      this.sequence = sequenceOf(id, this.sequence);
    } finally {
      this.replaying = false;
    }
  }

  /** New output only; a reconnect resumes here without repeating anything. */
  data(id: string | null, data: string): void {
    const wasReplaying = this.replaying;
    this.replaying = true;
    try {
      this.terminal.write(decodeBase64(data));
      this.sequence = sequenceOf(id, this.sequence);
    } finally {
      this.replaying = wasReplaying;
    }
  }

  resize(message: { cols: number; rows: number }): void {
    if (message.cols === this.cols && message.rows === this.rows) return;
    this.cols = message.cols;
    this.rows = message.rows;
    this.terminal.resize(this.cols, this.rows);
  }

  exit(message: { code: number }): void {
    this.exited = { code: message.code };
  }
}

function sequenceOf(id: string | null, fallback: number): number {
  const parsed = id === null ? Number.NaN : Number(id);
  return Number.isFinite(parsed) ? parsed : fallback;
}
