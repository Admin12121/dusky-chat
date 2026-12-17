#!/usr/bin/env bash
# Dusky Chat: install & update.
#
#   first install : ./install.sh <UPSTASH_REDIS_REST_URL> <UPSTASH_REDIS_REST_TOKEN> [room]
#   update        : git pull && ./install.sh        (the key is remembered)
#   new key/room  : ./install.sh <url> <token> [room]
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$HERE/packaging"
PREFIX="$HOME/.local/share/dusky-chat"
BIN="$HOME/.local/bin"
CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
HYPR="$CFG/hypr"
SAVED="$CFG/dusky-chat/config.json"
MARK="-- dusky-chat"

c_b=$'\e[1;34m' c_g=$'\e[32m' c_y=$'\e[33m' c_r=$'\e[31m' c_0=$'\e[0m'
step() { printf '%s::%s %s\n' "$c_b" "$c_0" "$*"; }
ok()   { printf '   %s✓%s %s\n' "$c_g" "$c_0" "$*"; }
warn() { printf '   %s!%s %s\n' "$c_y" "$c_0" "$*"; }
die()  { printf '%s✗ %s%s\n' "$c_r" "$*" "$c_0" >&2; exit 1; }
usage() { sed -n '3,7p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
[[ ${1:-} == -h || ${1:-} == --help ]] && usage

printf '%s╭──────────── Dusky Chat ────────────╮%s\n' "$c_b" "$c_0"
printf '%s╰─────────── install/update ─────────╯%s\n' "$c_b" "$c_0"

# ------------------------------------------------------------------ 0. the key
# args > .env > previously installed key > ask
URL="" TOKEN="" ROOM=""
json_get() { sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" "$2" 2>/dev/null | head -1; }
env_get()  { sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}[[:space:]]*$/\1/p" "$2" 2>/dev/null | head -1; }

if [[ $# -ge 1 ]]; then
  URL="${1%/}" TOKEN="${2:-}" ROOM="${3:-}"
  [[ $URL =~ ^https://[A-Za-z0-9.-]+\.upstash\.io$ ]] ||
    { printf '%s✗ first argument must be the REST URL, e.g. https://xxxx.upstash.io%s\n' "$c_r" "$c_0" >&2; usage 1; }
  [[ -n $TOKEN ]] || { printf '%s✗ missing UPSTASH_REDIS_REST_TOKEN%s\n' "$c_r" "$c_0" >&2; usage 1; }
  KEY_FROM="arguments"
elif [[ -f $HERE/.env && -n $(env_get UPSTASH_REDIS_REST_TOKEN "$HERE/.env") ]]; then
  URL=$(env_get UPSTASH_REDIS_REST_URL "$HERE/.env") TOKEN=$(env_get UPSTASH_REDIS_REST_TOKEN "$HERE/.env")
  ROOM=$(env_get DUSKY_CHAT_ROOM "$HERE/.env")
  KEY_FROM=".env"
elif [[ -f $SAVED && -n $(json_get restToken "$SAVED") ]]; then
  URL=$(json_get restUrl "$SAVED") TOKEN=$(json_get restToken "$SAVED") ROOM=$(json_get room "$SAVED")
  KEY_FROM="your existing install"
elif [[ -x $HERE/dusky-chat ]]; then
  KEY_FROM="bundle"   # prebuilt release: the key is already inside the binary
elif [[ -t 0 ]]; then
  warn "first install: paste your Upstash REST credentials (console.upstash.com → Redis → Connect → REST)"
  read -rp  "   UPSTASH_REDIS_REST_URL:   " URL
  read -rsp "   UPSTASH_REDIS_REST_TOKEN: " TOKEN; echo
  read -rp  "   Room name [general]:      " ROOM
  URL="${URL%/}"
  KEY_FROM="prompt"
else
  printf '%s✗ first install needs the key%s\n' "$c_r" "$c_0" >&2; usage 1
fi
ROOM="${ROOM:-general}"
[[ $KEY_FROM == bundle ]] || ok "key from $KEY_FROM (room: $ROOM)"

save_key() {
  [[ -n $TOKEN ]] || return 0
  mkdir -p "$CFG/dusky-chat"
  ( umask 077
    printf '{\n  "restUrl": "%s",\n  "restToken": "%s",\n  "room": "%s"\n}\n' "$URL" "$TOKEN" "$ROOM" > "$SAVED" )
}

# ------------------------------------------------------------------ 1. get the binary
if [[ -x $HERE/dusky-chat ]]; then
  SRC_BIN="$HERE/dusky-chat"
  ok "using prebuilt binary"
  ldconfig -p 2>/dev/null | grep -q 'libwebkit2gtk-4.1.so' ||
    die "needs WebKitGTK: sudo pacman -S webkit2gtk-4.1   (Debian/Ubuntu: sudo apt install libwebkit2gtk-4.1-0)"
elif [[ -f $HERE/package.json ]]; then
  step "Building from source"
  cd "$HERE"
  command -v npm >/dev/null   || die "needs Node.js + npm:  sudo pacman -S nodejs npm"
  command -v cargo >/dev/null || die "needs Rust:  sudo pacman -S rust   (or https://rustup.rs)"
  pkg-config --exists webkit2gtk-4.1 2>/dev/null || die "needs WebKitGTK:  sudo pacman -S webkit2gtk-4.1"
  if [[ -n $TOKEN && $KEY_FROM != ".env" ]]; then
    ( umask 077
      printf 'UPSTASH_REDIS_REST_URL="%s"\nUPSTASH_REDIS_REST_TOKEN="%s"\nDUSKY_CHAT_ROOM="%s"\n' "$URL" "$TOKEN" "$ROOM" > .env )
    ok "wrote .env"
  fi
  # (re)install deps on first run or whenever package-lock.json changed (git pull)
  if [[ ! -d node_modules/@tauri-apps/cli || package-lock.json -nt node_modules/.package-lock.json ]]; then
    step "Installing dependencies"
    npm ci --no-fund --no-audit
  fi
  rm -f src-tauri/target/release/dusky-chat   # never install a stale build
  UPSTASH_REDIS_REST_URL="$URL" UPSTASH_REDIS_REST_TOKEN="$TOKEN" DUSKY_CHAT_ROOM="$ROOM" npm run build
  SRC_BIN="$HERE/src-tauri/target/release/dusky-chat"
  [[ -x $SRC_BIN ]] || die "build failed"
  ok "built ($(du -h "$SRC_BIN" | cut -f1))"
else
  die "run this from the dusky-chat source folder or an extracted release bundle"
fi

# ------------------------------------------------------------------ 2. stop the old one
UPDATING=0
[[ -x $PREFIX/dusky-chat || -d $PREFIX/app ]] && UPDATING=1
if ((UPDATING)); then step "Updating $PREFIX"; else step "Installing to $PREFIX"; fi
systemctl --user stop dusky_chat.service >/dev/null 2>&1 || true
[[ -x $BIN/dusky-chat-toggle ]] && "$BIN/dusky-chat-toggle" quit >/dev/null 2>&1 || true
for _ in {1..25}; do pgrep -u "$UID" -x dusky-chat >/dev/null || break; sleep 0.2; done
pkill -u "$UID" -x dusky-chat 2>/dev/null || true
rm -f "${XDG_RUNTIME_DIR:-/tmp}/dusky-chat.sock"

# migrate from the old Electron build: drop it and its Chromium cache (keep profile + key)
if [[ -d $PREFIX/app ]]; then
  rm -rf "$PREFIX/app"
  find "$CFG/dusky-chat" -mindepth 1 -maxdepth 1 ! -name profile.json ! -name config.json -exec rm -rf {} + 2>/dev/null || true
  ok "removed the old Electron build"
fi

# ------------------------------------------------------------------ 3. install
mkdir -p "$PREFIX" "$BIN"
install -m755 "$SRC_BIN" "$PREFIX/dusky-chat.new" && mv -f "$PREFIX/dusky-chat.new" "$PREFIX/dusky-chat"
install -m755 "$PKG/dusky-chat" "$BIN/dusky-chat"
install -m755 "$PKG/dusky-chat-toggle" "$BIN/dusky-chat-toggle"
save_key
ok "app + launchers ($BIN/dusky-chat, dusky-chat-toggle)"
install -Dm644 "$PKG/dusky-chat.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/dusky-chat.svg"
install -Dm644 "$PKG/dusky_chat.desktop" "$HOME/.local/share/applications/dusky_chat.desktop"
command -v update-desktop-database >/dev/null && update-desktop-database -q "$HOME/.local/share/applications" 2>/dev/null || true
ok "desktop entry + icon"

# ------------------------------------------------------------------ 4. Hyprland
step "Hyprland: window rule + Ctrl+Super+C"
if [[ -f $HYPR/hyprland.lua ]]; then
  install -m644 "$PKG/dusky_chat.lua" "$HYPR/dusky_chat.lua"
  target="$HYPR/hyprland.lua"
  [[ -f $HYPR/edit_here/hyprland.lua ]] && target="$HYPR/edit_here/hyprland.lua"   # Dusky keeps user edits here
  grep -q 'require, "dusky_chat"' "$target" || printf '\n%s\npcall(require, "dusky_chat")\n' "$MARK" >> "$target"
  ok "lua: $HYPR/dusky_chat.lua"
elif [[ -f $HYPR/hyprland.conf ]]; then
  ver=$(hyprctl version 2>/dev/null | grep -oP 'Hyprland \K[0-9]+\.[0-9]+' | head -1 || true)
  if [[ -n $ver && ${ver%%.*} == 0 && ${ver#*.} -lt 53 ]]; then
    install -m644 "$PKG/dusky_chat.legacy.conf" "$HYPR/dusky_chat.conf"
  else
    install -m644 "$PKG/dusky_chat.conf" "$HYPR/dusky_chat.conf"
  fi
  grep -q 'dusky_chat.conf' "$HYPR/hyprland.conf" ||
    printf '\n# dusky-chat\nsource = %s/dusky_chat.conf\n' "$HYPR" >> "$HYPR/hyprland.conf"
  ok "conf: $HYPR/dusky_chat.conf (Hyprland ${ver:-?})"
else
  warn "no Hyprland config found: bind Ctrl+Super+C to $BIN/dusky-chat-toggle"
fi
hyprctl reload >/dev/null 2>&1 || true

# ------------------------------------------------------------------ 5. notifications: text only, no box
step "Notifications"
MAKO_DIR="$CFG/mako"
if command -v mako >/dev/null || [[ -d $MAKO_DIR ]]; then
  mkdir -p "$MAKO_DIR"
  install -m644 "$PKG/mako-dusky-chat.ini" "$MAKO_DIR/dusky-chat.ini"
  # criteria must come last, so the include goes at the end of the config
  grep -q 'dusky-chat.ini' "$MAKO_DIR/config" 2>/dev/null ||
    printf '\n# dusky-chat\ninclude=%s\n' "$MAKO_DIR/dusky-chat.ini" >> "$MAKO_DIR/config"
  makoctl reload >/dev/null 2>&1 || true
  ok "mako: $MAKO_DIR/dusky-chat.ini"
fi
if command -v dunst >/dev/null; then
  DUNST="$CFG/dunst/dunstrc"
  mkdir -p "$CFG/dunst"
  if ! grep -q '^\[dusky_chat\]' "$DUNST" 2>/dev/null; then
    { printf '\n'; cat "$PKG/dunst-dusky-chat.conf"; } >> "$DUNST"
  fi
  dunstctl reload >/dev/null 2>&1 || true
  ok "dunst: rule [dusky_chat] in $DUNST"
fi
command -v mako >/dev/null || command -v dunst >/dev/null ||
  warn "mako/dunst not found: notifications will use your daemon's default style"

# ------------------------------------------------------------------ 6. autostart (hidden, in background)
step "Autostart"
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  install -Dm644 "$PKG/dusky_chat.service" "$CFG/systemd/user/dusky_chat.service"
  systemctl --user daemon-reload
  systemctl --user enable dusky_chat.service >/dev/null 2>&1
  systemctl --user restart dusky_chat.service || warn "could not start the service now"
  ok "systemd user service dusky_chat.service"
else
  warn "no systemd user session: add '$BIN/dusky-chat --hidden' to your autostart"
  setsid nohup "$BIN/dusky-chat" --hidden >/dev/null 2>&1 < /dev/null &
fi

case ":$PATH:" in *":$BIN:"*) ;; *) warn "$BIN is not in PATH";; esac
((UPDATING)) && ok "updated: your username and key were kept"
printf '\n%sDone.%s Press %sCtrl + Super + C%s to open the chat (Esc hides it).\n' "$c_g" "$c_0" "$c_b" "$c_0"
sleep 1
"$BIN/dusky-chat-toggle" show >/dev/null 2>&1 || true
