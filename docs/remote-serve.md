# Running Terax without a desktop session

`--remote-serve` starts Terax with remote access already on and the main
window hidden, so a machine nobody sits at still serves its terminals to a
browser. It serves two pages: `/monitor`, a light view of the open terminals
for phones, and `/app/`, the whole app (needs the `app` grant); `/` opens the
monitor. Pair a device from that browser: open `/monitor` with a pairing code,
at `https://<machine>.<tailnet>.ts.net/` with [HTTPS](#https) or
`http://<host>:<port>/` without. On start, `--remote-serve` prints one pairing URL to
stderr (`journalctl --user -u terax-remote` under systemd). Each code works
once and expires after 10 minutes. For another code, without a restart, send
the `terax` process `SIGHUP`; it prints a new URL the same way. Under systemd,
add `ExecReload` to the unit (see the unit below), then:

```sh
systemctl --user reload terax-remote
journalctl --user -u terax-remote | grep "pair a browser" | tail -1
```

A pairing is a cookie, and a browser keeps a cookie per address. Moving from
`http://100.x.y.z:7681` to the HTTPS name (or any other address) needs one new
pairing per device. The earlier pairings are not deleted: they stay in
Settings → Remote and keep working on the old address. Revoke the ones no
longer used there.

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
| `--public-host NAME` | A name a reverse proxy (a Cloudflare Tunnel) serves this at over HTTPS on 443, e.g. `terax.example.com`. Requests for it are accepted without a port. |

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
  A terminal wider than the screen is scaled down only to readable text
  (about 11 px) and scrolls sideways, keeping the cursor column in view unless
  you scroll away; pinch or the −/+ buttons zoom, and the zoom is remembered
  on the device. A device with the **Type** grant also gets a
  **Desktop | Mobile** switch, whether or not typing is on. Mobile resizes the shell itself to the phone's
  grid and refits on rotation or when the keyboard opens. Desktop puts the
  shell back to the size it had before Mobile, remembered per terminal on
  that device; without that memory (Mobile was switched on elsewhere) it uses
  the size the desktop's own view last gave the shell, and when the host does
  not know that either the switch is disabled rather than guess. A reload
  never resizes; the switch shows Mobile while the shell still has the phone's
  size. One shell has one size and the last resizer wins: the desktop shows
  the phone's size until its own view refits (for example when its pane or
  window changes size) or the switch goes back to Desktop.
- `/app/` is the whole workspace in the browser: spaces, terminals, the file
  explorer, the editor, source control and AI. It needs the `app` grant, which
  lets the device run anything the signed-in user can.
  Each `/app` tab of a browser is its own session with its own spaces: a
  reload keeps the tab's spaces, and a new or duplicated tab is a new tab. A
  browser may keep 2 `/app` tabs open over plain HTTP and 3 over HTTPS, and
  the host serves 3 `/app` tabs in all; one more tab says which limit it hit
  and offers **Reload**. A tab closed less than 60 s ago gives its place to a
  new one. A space shows in one tab at a time: **Bring here** moves it, and
  the tab that showed it lets it go.

Settings -> Remote shows each paired device with a **Type**, **Tabs** and
**App** switch and a **Revoke** button; a revoke ends that device's browser
sessions. The **Monitor** link in `/app` hands this page's spaces to the host's
main window before switching, and **Open full app** on the monitor takes them
back.

## What happens to /app's terminals when the page goes away

Nothing. A page only views shells; they belong to the Terax process and run
until you close their tab or quit Terax. The store records which window shows
each space (`remote-<device>-<tab>` for a browser tab), and every window
renders what the store says and views those shells. A reload is a new view of
the same spaces: the page gets each terminal's history and its live output
with no gap. When a page is gone for good (a closed tab, or a sleeping laptop
after the 60 s grace), its spaces go back to main with their shells still
running, so the monitor lists them and any device can bring one over. The one
exception is a revoked `app` grant on a headless host, where nobody at the
machine could close them: the shells of every tab of that device are closed.

## Quick start on a fresh VPS

From a bare Debian or Ubuntu server (x86_64) to a paired phone. Each step is
explained in the sections below.

1. Install the virtual display and Terax. The `.deb` installs `terax` and
   `terax-cli` in `/usr/bin` and pulls in WebKitGTK. Replace the version with
   the release you want.

   ```sh
   sudo apt update && sudo apt install -y xvfb curl
   curl -fLO https://github.com/mahdyarief/terax-ai/releases/download/v0.9.9-dy/Terax_0.9.9-dy_amd64.deb
   sudo apt install -y ./Terax_0.9.9-dy_amd64.deb
   ```

2. Choose how your devices reach it:

   - **Tailscale (recommended).** Install it on the server and on each device,
     signed in to the same tailnet. Use `--bind tailscale` below.

     ```sh
     curl -fsSL https://tailscale.com/install.sh | sh
     sudo tailscale up
     ```

   - **Cloudflare Tunnel with Cloudflare Access.** Keep `--bind loopback`
     and add `--public-host terax.example.com`. Terax then accepts requests
     for that name with no port, as the tunnel sends them. In the Cloudflare
     dashboard (Zero Trust → Networks → Tunnels), give a tunnel on this
     server the public hostname `terax.example.com` with the service
     `http://localhost:7681`. Then add a self-hosted Access application for the
     same hostname, so only you get past Cloudflare's login. Terax's pairing
     is still required after it. Browsers reach it at
     `https://terax.example.com/monitor`.

   - **SSH tunnel, no Tailscale.** Keep the default `--bind loopback`, so
     nothing is exposed to the internet. From a laptop:
     `ssh -N -L 7681:localhost:7681 user@vps`, then open
     `http://localhost:7681/monitor`.

   Do not use `--bind all` on a public server without HTTPS in front of it.

3. Run it as a service. Save the
   [systemd user unit](#systemd-user-unit) as
   `~/.config/systemd/user/terax-remote.service`, with `%h/.local/bin/terax`
   changed to `/usr/bin/terax`. With a Cloudflare or SSH tunnel, change
   `--bind tailscale` to `--bind loopback` (plus `--public-host <name>` for
   Cloudflare). Then:

   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now terax-remote
   loginctl enable-linger "$USER"   # keep running after you log out
   ```

4. Pair a device. Open the URL from the journal on the device; the code works
   once, within 10 minutes. If it expired, `systemctl --user reload
   terax-remote` prints a new one.

   ```sh
   journalctl --user -u terax-remote | grep "pair a browser" | tail -1
   ```

   Over the SSH tunnel, open the printed path on `http://localhost:7681`.

5. With `--bind tailscale`, [HTTPS](#https) is on by default: open
   `https://<machine>.<tailnet>.ts.net/` instead of the `100.x` address. It
   needs HTTPS certificates enabled for the tailnet and
   `sudo tailscale set --operator=$USER` once; without them Terax serves plain
   HTTP and logs why. `--no-https` turns it off.

To update, download the new `.deb`, `sudo apt install -y ./Terax_<version>_amd64.deb`,
then `systemctl --user restart terax-remote`.

## Linux without a display

The webview needs an X server even though nothing is shown. `xvfb-run` gives it
one. The host's main window stays mapped on that virtual display (nobody sees
it): WebKit suspends a hidden webview, and a suspended main window would stop
following the store, so the spaces a browser leaves to it would not be shown
there.

```sh
xvfb-run -a terax --remote-serve --bind tailscale --port 7681
```

Install the runtime dependencies first (the WebKitGTK the app links against is
not in a bare server image):

```sh
sudo apt install xvfb libwebkit2gtk-4.1-0 libgtk-3-0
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

With `tailscale serve`, the browser gets a real certificate on 443 and speaks
HTTP/2, so open tabs no longer share the six connections a browser allows over
plain HTTP, and clipboard and other secure-context features work. It is on by
default with the Tailscale bind, in Settings → Remote and for `--remote-serve`
(`--no-https` turns it off). Terax refuses to add to a serve configuration it
did not create, takes back its own mount left by an earlier run, and removes it
on stop.

## Installing /app as an app

Each host can be installed as its own app, named "Terax · <machine>", from the
browser's install or "Add to Home screen" action on `/app/` or `/monitor`.

- Install from the HTTPS address (`https://<machine>.<tailnet>.ts.net`). A
  browser installs only from a secure context, and an install belongs to the
  address it came from, as a pairing does.
- One install per host. Several hosts give several apps, told apart by name.
- On iPhone and iPad an app added to the Home Screen keeps its own storage, so
  it pairs separately from Safari.
- There is no service worker: the app always loads the bundle of the Terax it
  talks to, and it needs that host to be reachable to open.
- Settings → Remote → Other Terax hosts keeps a list of other hosts' addresses
  in this browser, with Open to go to one. On Android, Open goes through the
  browser; use its "Open in app" to switch to that host's installed app.
