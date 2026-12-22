import { invoke } from "@tauri-apps/api/core";
import type { StateTransport } from "./stream";
import {
  AccessDenied,
  InvalidTopic,
  StreamExpired,
} from "./streamErrors";

const DENIED = new Set(
  "unauthenticated unassigned forbidden grant_changed session_superseded not_found".split(
    " ",
  ),
);

async function call(cmd: string, args: Record<string, unknown>) {
  try {
    return await invoke(cmd, args);
  } catch (error) {
    const value = error as { code?: unknown; message?: unknown };
    const code = value && typeof value === "object" ? value.code : "";
    const message =
      typeof error === "string" ? error : ((error as Error)?.message ?? "");
    if (code === "stream_expired" || message === "state stream is closed")
      throw new StreamExpired();
    if (code === "invalid_topic" || message === "invalid state topic")
      throw new InvalidTopic();
    if (DENIED.has(String(code))) throw new AccessDenied(String(code));
    throw error;
  }
}

/** Remote `/app/` state transport: table commands through POST /api/app/invoke. */
export const remoteStateTransport: StateTransport = {
  async open() {
    const token = await call("state_stream_open", {});
    if (typeof token !== "string" || token.length === 0)
      throw new Error("state_stream_open returned no token");
    return token;
  },
  async subscribe(topic, token) {
    try {
      await call("state_subscribe", { topic, token });
    } catch (error) {
      if (
        // One refused panel must not end the stream of the whole page.
        /^(explorer|workers):/.test(topic) &&
        error instanceof AccessDenied &&
        error.code === "not_found"
      )
        throw new InvalidTopic();
      throw error;
    }
  },
  async unsubscribe(topic, token) {
    await call("state_unsubscribe", { topic, token });
  },
  async poll(token, since) {
    return call("state_poll", { token, since });
  },
};
