import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { usePreferencesStore } from "@/modules/settings/preferences";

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

  useEffect(() => {
    if (!hydrated || applied.current === terminalHost) return;
    applied.current = terminalHost;
    invoke("host_set_enabled", { enabled: terminalHost }).catch((error) => {
      applied.current = null;
      toast.message("Background terminals are off", {
        description: `${String(error)} Terminals keep running inside Terax.`,
      });
    });
  }, [hydrated, terminalHost]);

  useEffect(() => {
    const pending = listen<string>("terax://host-fallback", (event) => {
      toast.message("Terminals are running inside Terax", {
        description: String(event.payload),
      });
    });
    return () => {
      void pending.then((off) => off());
    };
  }, []);

  return null;
}
