import { createSignal, Show } from "solid-js";
import { pairDevice, RemoteError, type Device } from "./api";

export type PairingOutcome = "paired" | "failed";
export type PairingMessage = { kind: PairingOutcome; text: string };

const CODE_LENGTH = 6;

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "Android phone";
  if (/iPhone|iPad/.test(ua)) return "iPhone";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux PC";
  return "Browser";
}

function messagesFor(status: number, text: string): PairingMessage {
  if (status === 401) {
    return {
      kind: "failed",
      text: text || "That code has expired. Start remote access again and use the new code.",
    };
  }
  if (status === 429) {
    return {
      kind: "failed",
      text: text || "Too many tries. Wait a moment, then use a fresh code.",
    };
  }
  if (status === 400) {
    return {
      kind: "failed",
      text: text || "The code is not valid. Check it and try again.",
    };
  }
  return { kind: "failed", text: text || `Could not pair (${status}). Try again.` };
}

/**
 * The unpaired browser's whole world. Ported from React PairingScreen.
 * Codes are single-use: every failed submit fetches a fresh one. A device
 * name is remembered only for the next keystroke of convenience.
 */
export function PairingScreen(props: {
  onPaired: (device: Device) => void;
}) {
  const [code, setCode] = createSignal("");
  const [deviceName, setDeviceName] = createSignal(defaultDeviceName());
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal<PairingMessage | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const submit = async (event: Event) => {
    event.preventDefault();
    const digits = code().replace(/\D/g, "");
    if (!digits || busy()) return;
    setBusy(true);
    setMessage(null);
    try {
      const device = await pairDevice(digits, deviceName().trim() || defaultDeviceName());
      props.onPaired(device);
    } catch (error) {
      if (error instanceof RemoteError) {
        setMessage(messagesFor(error.status, error.message));
      } else {
        setMessage({
          kind: "failed",
          text: error instanceof Error ? error.message : String(error),
        });
      }
      // One code, one use: clear so the next submit uses a fresh code.
      setCode("");
      setNotice("Codes are single-use. Paste the new code from Terax.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="mx-auto flex min-h-dvh w-full max-w-sm flex-col items-center justify-center gap-4 p-4">
      <h1 class="text-xl font-semibold">Connect to Terax</h1>
      <p class="text-center text-sm text-muted-foreground">
        In Terax, open Settings → Remote, turn on remote access, and copy the
        pairing code it shows. It expires after a few minutes and works once.
      </p>
      <form onSubmit={(event) => void submit(event)} class="flex w-full flex-col gap-3">
        <label class="flex flex-col gap-1 text-res-xs text-muted-foreground">
          Pairing code
          <input
            value={code()}
            onInput={(event) => { setCode(event.currentTarget.value); }}
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength={Math.max(CODE_LENGTH, code().length)}
            placeholder="123456"
            aria-invalid={message()?.kind === "failed" ? "true" : undefined}
            class="h-11 rounded border border-border bg-background px-3 font-mono text-base tracking-widest outline-none focus:border-primary"
          />
        </label>
        <label class="flex flex-col gap-1 text-res-xs text-muted-foreground">
          This device's name
          <input
            value={deviceName()}
            onInput={(event) => { setDeviceName(event.currentTarget.value); }}
            class="h-11 rounded border border-border bg-background px-3 text-sm outline-none focus:border-primary"
          />
        </label>
        <Show when={message()}>
          {(m) => (
            <p role="status" class="text-sm text-destructive">
              {m().text}
            </p>
          )}
        </Show>
        <Show when={notice()}>
          <p role="status" class="text-res-xs text-muted-foreground">
            {notice()}
          </p>
        </Show>
        <button
          type="submit"
          disabled={busy() || code().replace(/\D/g, "").length === 0}
          class="h-11 rounded bg-primary text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {busy() ? "Connecting…" : "Connect"}
        </button>
      </form>
    </main>
  );
}
