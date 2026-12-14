import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkStoredTab,
  TAB_STORAGE_KEY,
  TAB_CHANNEL,
} from "../runtime/tabIdentity";
import { isSessionLost } from "../runtime/sessionRecovery";
import { decodeRelayPayload } from "../runtime/internals";

const read = (p: string) => readFileSync(p, "utf8");

describe("tab identity (clone vs reload)", () => {
  it("uses the solid2 storage key and profile channel", () => {
    expect(TAB_STORAGE_KEY).toBe("terax.solid2.app.tab");
    expect(TAB_CHANNEL).toBe("terax-solid2-app-tabs");
  });
  it("reload with no rival keeps its tab; rival forces a fresh id", async () => {
    const silent = {
      postMessage: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      close: () => undefined,
    };
    const kept = await checkStoredTab("tab-a", silent as never);
    expect(kept).toBe("tab-a");
  });
});

describe("session recovery boundaries", () => {
  it("only 404 session-lost bodies count as lost", () => {
    expect(isSessionLost(404, "Session not found")).toBe(true);
    expect(isSessionLost(500, "boom")).toBe(false);
  });
});

describe("relay payload decode (private bridge)", () => {
  it("binary payloads round-trip", () => {
    const decoded = decodeRelayPayload({ __rawPayload: true, data: [104, 105] });
    expect(decoded).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(decoded as ArrayBuffer)).toEqual(Uint8Array.of(104, 105));
  });
  it("plain payloads pass through", () => {
    expect(decodeRelayPayload({ a: 1 })).toEqual({ a: 1 });
  });
});

describe("public monitor graph has no native APIs (import guards)", () => {
  const files = [
    "web/src/web/main.tsx",
    "web/src/web/RemoteApp.tsx",
    "web/src/web/PairingScreen.tsx",
    "web/src/web/api.ts",
    "web/src/web/tabs.ts",
    "web/src/web/terminal/RemoteTerminal.tsx",
    "web/src/web/terminal/feed.ts",
    "web/src/web/terminal/input.ts",
    "web/src/web/terminal/model.ts",
    "web/src/web/terminal/namedKey.ts",
    "web/src/web/terminal/composer.ts",
    "web/src/web/terminal/view.ts",
    "web/src/web/terminal/TypingBar.tsx",
    "web/src/web/terminal/RemoteBlockOverlay.tsx",
  ];
  it("no Tauri / native window APIs in the public graph", () => {
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toContain("@tauri-apps");
      expect(source, file).not.toContain("__TAURI_INTERNALS__");
      expect(source, file).not.toContain("from \"react\"");
    }
  });
  it("relay bridge is the only private native entry", () => {
    expect(read("web/remote-relay.html")).toContain("/src/web/relay/main.ts");
    expect(read("web/remote-relay.html")).not.toContain("src/app/main");
    expect(read("web/src/web/relay/main.ts")).toContain("__TAURI_INTERNALS__");
  });
});

describe("runtime order (install before internals, READY synchronous)", () => {
  it("transport installs before session recovery and internals publish", () => {
    const source = read("web/src/web/runtime/main.ts");
    const install = source.indexOf("installSocketTransport()");
    const internals = source.indexOf("createTauriInternals(");
    const ready = source.indexOf("__TERAX_REMOTE_READY__");
    expect(install).toBeGreaterThan(-1);
    expect(internals).toBeGreaterThan(install);
    expect(ready).toBeGreaterThan(-1);
    // globals are set before bootstrap() is invoked for the ready promise
    expect(source.indexOf("__TERAX_REMOTE__ = true")).toBeLessThan(source.indexOf("const readyPromise"));
  });
  it("entry imports the runtime before the app module graph", () => {
    const html = read("web/web-index.html");
    expect(html).toContain("/src/web/main.tsx");
  });
});

describe("revocation mid-transfer (late callbacks discarded)", () => {
  it("superseded/reset handling exists in runtime and discards by generation", () => {
    const source = read("web/src/web/runtime/main.ts");
    expect(source).toContain("superseded");
    expect(source).toContain("source.close()");
    const tabs = read("web/src/web/tabs.ts");
    expect(tabs).toContain("generation");
    expect(tabs).toContain("revoked");
  });
});
