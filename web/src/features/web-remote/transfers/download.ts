/** Downloads a file the terminal produced. Session-scoped like upload. */
export async function downloadFile(
  name: string,
  sessionId: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<Blob> {
  const res = await fetchFn(`/api/app/download/${encodeURIComponent(name)}?session=${encodeURIComponent(sessionId)}`, {
    headers: { "X-Terax-Remote": "1", "X-Terax-Session": sessionId },
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return res.blob();
}

/** Triggers a browser save for a downloaded blob; caller revokes the URL. */
export function saveBlob(blob: Blob, name: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  return url;
}
