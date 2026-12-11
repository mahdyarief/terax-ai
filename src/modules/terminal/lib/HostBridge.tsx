import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

/**
 * Applies `terminal.host` once the preferences are loaded: the setting is
 * off by default, and the in-process engine is the permanent fallback. A
 * host that cannot start says so here, once, while the terminals keep
 * working inside the app.
 */
export function HostBridge() {
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const terminalHost = usePreferencesStore((s) => s.terminalHost);
  const applied = useRef<boolean | null>(null);

  // The desktop process applies the setting at start; a browser page must
  // not start or stop the host as a side effect of booting.
  const remote = isRemoteRuntime();

  useEffect(() => {
    if (remote || !hydrated || applied.current === terminalHost) return;
    applied.current = terminalHost;
    invoke("host_set_enabled", { enabled: terminalHost }).catch((error) => {
      applied.current = null;
      toast.message("Background terminals are off", {
        description: `${String(error)} Terminals keep running inside Terax.`,
      });
    });
  }, [hydrated, remote, terminalHost]);

  useEffect(() => {
    if (remote) return;
    const pending = listen<string>("terax://host-fallback", (event) => {
      toast.message("Terminals are running inside Terax", {
        description: String(event.payload),
      });
    });
    return () => {
      void pending.then((off) => off());
    };
  }, [remote]);

  return null;
}
