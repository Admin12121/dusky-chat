# Dusky Chat

> **Prototype.** A tiny realtime chat popup for Hyprland, styled like **Dusky Polkit**.

<p align="center">
  <img src="docs/chat.png" alt="Dusky Chat: chat view" width="360" />
  &nbsp;&nbsp;
  <img src="docs/onboarding.png" alt="Dusky Chat: first start, pick a username" width="360" />
</p>
<p align="center"><sub>Left: the chat (live typing, online count, grouped messages). Right: first start, where you pick a username. No account needed.</sub></p>

It floats pinned in the bottom-left corner and never traps focus.
**Ctrl + Super + C** toggles it, **Esc** hides it. Messages vanish after **30 minutes**.

Built with Tauri (Rust + WebKitGTK), React, shadcn [`@coss/chat`](https://coss.com/ui), and Upstash Redis
(REST + a live stream: no Redis client library and no open TCP port).
The app is a **3.6 MB** binary using about 180 MB of RAM, and the shareable bundle is **1.6 MB**.

## Install / update

```bash
# first time
./install.sh <UPSTASH_REDIS_REST_URL> <UPSTASH_REDIS_REST_TOKEN> [room]

# update: the key is remembered, so no arguments are needed
git pull && ./install.sh
```

`install.sh` builds the app, installs it, adds the Hyprland window rule and keybind,
enables autostart (hidden, in the background), and opens the chat. On an update it replaces the
running app and keeps your username and key.

Where the key comes from, in order: arguments → `.env` → your existing install
(`~/.config/dusky-chat/config.json`) → it asks.
Pass new arguments at any time to switch key or room.

**Build requirements:** `rust`, `webkit2gtk-4.1`, `nodejs` + `npm`
(Arch: `sudo pacman -S rust webkit2gtk-4.1 nodejs npm`).

## Share with friends

Every build also makes `release/dusky-chat-<ver>-linux-x64.tar.gz` (~1.6 MB) with your key built in.
Friends extract it and run `./install.sh` (no Rust or Node needed, only `webkit2gtk-4.1`).
On first start each person picks a username. No accounts, no passwords.

When you push a newer commit and rebuild, everyone on an older build sees
*"update available · git pull && ./install.sh"* under the input.

## Use

| | |
|---|---|
| `Ctrl+Super+C` | toggle (focus when visible but unfocused) |
| `Esc` | hide |
| `Enter` / `Shift+Enter` | send / newline |
| `@name` | mention: highlighted, and notifies them even when muted |
| `/nick <name>` | change username |
| `/mute` · `/unmute` | silence notifications (except @mentions) |
| `/clear` | clear the local view |
| `/help` | list commands |

- **Unread count:** shown in the title while the window is hidden or unfocused.
- **Notifications:** only while the chat is hidden. There's one small text-only notification, updated in place ("rohan, sita" / "3 new · sita: …").
- **Links:** clickable, and they open in your browser.
- **Offline sends:** messages are queued (*"offline · will send when back"*) and sent automatically on reconnect.
- **Colours:** follow foot's matugen theme (`~/.config/foot/foot-colors.ini`).

## How it stays cheap on Upstash (free tier: 500k commands / month)

- **Sending a message:** 1 request (4 commands).
- **Hidden or idle:** almost free. The live stream stays open, with a single self-ping only after ~4–5 min of total silence
  (one ping keeps everyone's connection check satisfied). It also detects suspend and dead connections and reconnects itself.
- **Who's online:** a roll call ("who's here?") when you connect, and when you open the window if the
  last one was more than 3 minutes ago. Everyone answers once.
- **History:** fetched only on connect, or after being offline for a while.

## Files it installs

- `~/.local/share/dusky-chat/dusky-chat`: the app
- `~/.local/bin/dusky-chat`, `~/.local/bin/dusky-chat-toggle`
- `~/.config/hypr/dusky_chat.lua` (or `.conf`): window rule + keybind
- `~/.config/systemd/user/dusky_chat.service`
- `~/.config/mako/dusky-chat.ini` (+ one `include=` line in your mako config), or a `[dusky_chat]` rule in `dunstrc`: makes notifications text-only, with no box
- `~/.config/dusky-chat/profile.json` (username, mute) and `config.json` (key, mode 600)

`./uninstall.sh` removes the app (keeping your username and key); `--purge` removes everything.

## Dev

```bash
npm run dev        # tauri dev with hot reload
DUSKY_CHAT_ROOM=devtest DUSKY_CHAT_CONFIG_DIR=/tmp/dc DUSKY_CHAT_SOCKET=/tmp/dc.sock npm run dev
                   # isolated: own room, profile and socket, alongside your installed copy
```
