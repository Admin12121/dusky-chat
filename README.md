# Dusky Chat

Tiny realtime chat popup for Hyprland, styled like **Dusky Polkit**.
Floating, pinned, bottom-left. It never traps focus. **Ctrl + Super + C** toggles it, **Esc** hides it.
Built with Electron, React, shadcn `@coss/chat`, and Upstash Redis (pub/sub over TLS).

## Setup (one command)

```bash
./install.sh <UPSTASH_REDIS_REST_URL> <UPSTASH_REDIS_REST_TOKEN> [room]
```

This builds the app with the key built in, installs it, adds the Hyprland rule and keybind,
enables autostart, and opens the chat. Messages vanish after 30 minutes
(`DUSKY_CHAT_TTL_MINUTES` in `.env` changes this).

## Share with friends

`./install.sh` (or `npm run build`) also makes
`release/dusky-chat-<ver>-linux-x64.tar.gz`. It already contains your key.
Friends extract it and run `./install.sh`. No Node needed. On first start each person
picks a username. There are no accounts and no passwords.

> ⚠ The token ships inside the app, so anyone with the bundle has full access to that
> Redis database. Use a dedicated Upstash database just for the chat.

## Use

| | |
|---|---|
| `Ctrl+Super+C` | toggle (focus when visible but unfocused) |
| `Esc` | hide |
| `Enter` / `Shift+Enter` | send / newline |
| `/nick <name>` | change username |
| `/clear` | clear the local view |
| `/help` | list commands |

It runs hidden in the background as the `dusky_chat.service` systemd user unit and sends
desktop notifications for new messages while the window is hidden.
Its colors follow foot's matugen theme (`~/.config/foot/foot-colors.ini`).

## Files it installs

- `~/.local/share/dusky-chat/app`: the app
- `~/.local/bin/dusky-chat`, `~/.local/bin/dusky-chat-toggle`
- `~/.config/hypr/dusky_chat.lua` (or `.conf`): window rule + keybind
- `~/.config/systemd/user/dusky_chat.service`
- `~/.config/dusky-chat/profile.json`: your username

`./uninstall.sh [--purge]` removes everything.

## Dev

```bash
npm run dev     # vite + electron with HMR
DUSKY_CHAT_REDIS_URL=redis://127.0.0.1:6379 npm run dev   # against a local redis
```
