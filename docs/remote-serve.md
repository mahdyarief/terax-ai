# Running Terax without a desktop session

`--remote-serve` starts Terax with remote access already on and the main
window hidden, so a machine nobody sits at still serves its terminals to a
browser. It serves two pages: `/monitor`, a light view of the open terminals
for phones, and `/app/`, the whole app (needs the `app` grant); `/` opens the
monitor. Pair a device from that browser: open `http://<host>:<port>/monitor`
with a pairing code. On start, `--remote-serve` prints one pairing URL to
stderr (`journalctl --user -u terax-remote` under systemd). Each code works
once and expires after 10 minutes. For another code, without a restart, send
the `terax` process `SIGHUP`; it prints a new URL the same way. Under systemd,
add `ExecReload` to the unit (see the unit below), then:

```sh
systemctl --user reload terax-remote
journalctl --user -u terax-remote | grep "pair a browser" | tail -1
```

Send the signal to `terax` only. `systemctl kill` signals every process of the
unit, and `xvfb-run` exits on it. `SIGUSR1` is not used because WebKitGTK
needs it for garbage collection.

Up to 8 codes can be open at once, so several devices can pair; a new code
does not end the earlier ones. Five wrong codes in a row end every open code.
Desktops with a window can also create codes from Settings → Remote.

A device that pairs gets full access at once: typing, opening tabs, and the
full app at `/app/` (`"grant": {"input": true, "tabs": true, "app": true}`).
Devices paired before that keep what they had. To narrow or widen one without
a window, edit `~/.local/share/app.crynta.terax/remote-devices.json` while the
service is stopped, then start it again.

```sh
terax --remote-serve --bind tailscale --port 7681
```

Flags:

| Flag | Meaning |
|---|---|
| `--bind loopback` | This computer only (the default). |
| `--bind tailscale` | This machine's `100.x` address, inside WireGuard. |
| `--bind all` | Every interface; plain HTTP there needs the Settings opt-in. |
| `--port N` | The listener's port (default 7681). |

Settings → Remote shows the address, the paired devices and their grants. The
same listener, started from Settings without the flag, behaves identically.

## Using the browser views

After pairing, two pages share the host:

- `/monitor` is the light, phone-first view of the open terminals, grouped by
  space. It can type and open or close tabs only for a device whose grants
  allow it, and it asks before closing a tab whose agent is running or waiting.
  A space with a waiting agent shows an amber dot and sorts first; the header
  pill and the browser tab title count the waiting agents. Over HTTPS
  (Settings → Remote, `tailscale serve`) the drawer can also notify the
  browser; over plain HTTP the Notification API is unavailable and the drawer
  says so instead.
- `/app/` is the whole workspace in the browser: spaces, terminals, the file
  explorer, the editor, source control and AI. It needs the `app` grant, which
  lets the device run anything the signed-in user can.

Settings -> Remote shows each paired device with a **Type**, **Tabs** and
**App** switch and a **Revoke** button; a revoke ends that device's browser
sessions. The **Monitor** link in `/app` hands this page's spaces to the host's
main window before switching, and **Open full app** on the monitor takes them
back.

## What happens to /app's terminals when the page goes away

`/app/` hosts its spaces in a hidden relay window (`remote-<device>`). When the
page goes away without the Monitor switcher, the server does not kill its
shells:

- a reload replaces the device's session in place. The server freezes the
  relay's live terminals for that same relay label, destroys and rebuilds the
  relay window with fresh listeners, and the new page takes the set back at
  boot, before any restored tab could spawn a fresh shell. Scrollback comes
  back with the shells, and nothing waits on another window, so the terminals
  return in about a second;
- a closed tab, a sleeping laptop (after the 60 s grace) and a revoked `app`
  grant all end the session. On a desktop the server freezes the relay's live
  terminals and asks main to adopt them before the relay closes. On a headless
  host nobody can see main, so the set stays parked under the device's relay
  label until that device comes back (its next `/app` takes it at boot), is
  revoked, or 12 h pass; then the shells are closed;
- main attaches them with their scrollback and records the spaces as hosted
  there, so the monitor lists them and they keep running;
- the next `/app/` on that device reclaims the spaces it left (the relay label
  is stable per device), so the terminals come back as they were;
- a shell opened too recently to be in the saved layout comes back as a
  "Recovered terminal" tab instead of being killed.

A parked set nobody takes goes back to the relay after the 60 s grace and is
retired as above, except on a headless host, where it waits for its device
until the 12 h session idle timeout closes it. If main does not answer within
15 seconds, the server rolls the terminals back to the relay and closes it as
before, so a stalled host is never worse than a plain close. On a desktop with
a person at it, the rescued spaces appear there until the device comes back.

## Linux without a display

The webview needs an X server even though nothing is shown. `xvfb-run` gives it
one. The host's main window stays mapped on that virtual display (nobody sees
it): WebKit suspends a hidden webview, and a suspended main window never answers
a rescue or an App to Monitor move, so the moving page rolls back.

```sh
xvfb-run -a terax --remote-serve --bind tailscale --port 7681
```

Install the runtime dependencies first (the WebKitGTK the app links against is
not in a bare server image):

```sh
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0
```

## Installing the binaries

The app ships as two executables: `terax` and the `terax-cli` sidecar. The
sidecar is the `terax` command inside Terax terminals, the `terax hook` entry
agent hooks call, and the SSH askpass helper. It is a separate binary on purpose: those callers start it often and need it to
start in a millisecond without loading GTK and WebKit, and on Windows the app is
a GUI-subsystem binary with no console. The app looks for `terax-cli` only in
the directory of its own executable, which is where every bundle (`.deb`,
`.rpm`, AppImage, `.app`, installer) puts it.

Prefer installing a bundle. If you build from source with `tauri build
--no-bundle`, `tauri-build` has already placed both files in
`src-tauri/target/release/`; install them together:

```sh
install -m 755 src-tauri/target/release/terax src-tauri/target/release/terax-cli ~/.local/bin/
```

Copying `terax` alone leaves the log saying `terax-cli not found beside the
app executable`, and the features above are switched off.

## systemd user unit

`~/.config/systemd/user/terax-remote.service`:

```ini
[Unit]
Description=Terax remote terminal server
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
# xvfb-run -a picks a free display and sets DISPLAY itself.
ExecStart=/usr/bin/xvfb-run -a -s "-screen 0 1280x800x24" %h/.local/bin/terax --remote-serve --bind tailscale --port 7681
# `systemctl --user reload` prints a new pairing code to the journal.
ExecReload=/usr/bin/pkill -HUP -P $MAINPID -x terax
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now terax-remote
loginctl enable-linger "$USER"   # keep it running after logout
```

## HTTPS

With `tailscale serve`, the browser gets a real certificate on 443. Turn it on
in Settings → Remote (bind must be Tailscale). Terax refuses to add to a serve
configuration it did not create, and removes its own mount on stop.
