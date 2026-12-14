/**
 * Uploads one file to a terminal's PTY input. Ported from React.
 * Session-scoped: the session id comes from the caller (or a fresh
 * `/api/app/session` POST), never from persisted storage.
 */
export async function uploadFile(
  ptyId: number,
  file: File,
  sessionId?: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<void> {
  const session = sessionId ?? (await (await fetchFn("/api/app/session", {
    method: "POST",
    headers: { "X-Terax-Remote": "1", "Content-Type": "application/json" },
    body: "{}",
    credentials: "same-origin",
  })).json() as { id: string }).id;
  const body = await file.arrayBuffer();
  const res = await fetchFn(`/api/app/upload?session=${encodeURIComponent(session)}&pty=${ptyId}`, {
    method: "POST",
    headers: { "X-Terax-Remote": "1", "X-Terax-Session": session },
    body,
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`Upload failed (${res.status})`);
}
