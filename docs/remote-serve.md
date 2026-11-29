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

A new device may only watch. Without a window there is no Settings page to
grant typing or opening tabs, so edit the device store while the service is
stopped: in `~/.local/share/app.crynta.terax/remote-devices.json`, set the
device's `"grant": {"input": true, "tabs": true, "app": true}`, then start it
again. `app` lets the device open the full app at `/app/`.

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

- `/monitor` is the light, phone-first view of the open terminals. It can type
  and open or close tabs only for a device whose grants allow it.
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

- a reload, a closed tab, a sleeping laptop (after the 60 s grace) and a
  revoked `app` grant all end the session; before the relay closes, the server
  freezes its live terminals and asks the host's main window to adopt them;
- main attaches them with their scrollback and records the spaces as hosted
  there, so the monitor lists them and they keep running;
- the next `/app/` on that device reclaims the spaces it left (the relay label
  is stable per device), so the terminals come back as they were;
- a shell opened too recently to be in the saved layout comes back as a
  "Recovered terminal" tab instead of being killed.

If main does not answer within 15 seconds, the server rolls the terminals back
to the relay and closes it as before, so a stalled host is never worse than a
plain close. On a desktop with a person at it, the rescued spaces appear there
until the device comes back.

## Linux without a display

The webview needs an X server even though nothing is shown. `xvfb-run` gives it
one:

```sh
xvfb-run -a terax --remote-serve --bind tailscale --port 7681
```

Install the runtime dependencies first (the WebKitGTK the app links against is
not in a bare server image):

```sh
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0
```

## systemd user unit

`~/.config/systemd/user/terax-remote.service`:

```ini
[Unit]
Description=Terax remote terminal server
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
Environment=DISPLAY=:99
ExecStart=/usr/bin/xvfb-run -a -s "-screen 0 1280x800x24" /usr/local/bin/terax --remote-serve --bind tailscale --port 7681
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
