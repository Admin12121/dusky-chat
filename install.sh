#!/usr/bin/env bash
# Dusky Chat — one-shot installer.
#
#   ./install.sh <UPSTASH_REDIS_REST_URL> <UPSTASH_REDIS_REST_TOKEN> [room]
#
#   From the source repo : writes .env, builds the app with the key baked in, installs it.
#   From a release bundle: installs the prebuilt app (keys optional; they override the bundled ones).
#   No arguments         : uses an existing .env, or asks for the keys.
set -euo pipefail

usage() { sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
[[ ${1:-} == -h || ${1:-} == --help ]] && usage

ARG_URL="${1:-}" ARG_TOKEN="${2:-}" ARG_ROOM="${3:-general}"
if [[ -n $ARG_URL || -n $ARG_TOKEN ]]; then
  [[ $ARG_URL =~ ^https://[A-Za-z0-9.-]+\.upstash\.io/?$ ]] ||
    { echo "✗ first argument must be the REST URL, e.g. https://xxxx.upstash.io" >&2; usage 1; }
  [[ -n $ARG_TOKEN ]] || { echo "✗ missing UPSTASH_REDIS_REST_TOKEN" >&2; usage 1; }
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$HERE/packaging"
PREFIX="$HOME/.local/share/dusky-chat"
BIN="$HOME/.local/bin"
CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
HYPR="$CFG/hypr"
MARK="-- dusky-chat"

c_b=$'\e[1;34m' c_g=$'\e[32m' c_y=$'\e[33m' c_r=$'\e[31m' c_0=$'\e[0m'
step() { printf '%s::%s %s\n' "$c_b" "$c_0" "$*"; }
ok()   { printf '   %s✓%s %s\n' "$c_g" "$c_0" "$*"; }
warn() { printf '   %s!%s %s\n' "$c_y" "$c_0" "$*"; }
die()  { printf '%s✗ %s%s\n' "$c_r" "$*" "$c_0" >&2; exit 1; }

printf '%s╭──────────── Dusky Chat ────────────╮%s\n' "$c_b" "$c_0"
printf '%s╰──────────── installer ─────────────╯%s\n' "$c_b" "$c_0"

# ------------------------------------------------------------------ 1. get the app
if [[ -x $HERE/app/dusky-chat ]]; then
  SRC="$HERE/app"
  ok "using prebuilt app"
elif [[ -f $HERE/package.json ]]; then
  step "Building from source"
  command -v npm >/dev/null || die "npm is required to build (install nodejs + npm)"
  cd "$HERE"
  if [[ -n $ARG_URL ]]; then
    printf 'UPSTASH_REDIS_REST_URL="%s"\nUPSTASH_REDIS_REST_TOKEN="%s"\nDUSKY_CHAT_ROOM="%s"\n' \
      "${ARG_URL%/}" "$ARG_TOKEN" "$ARG_ROOM" > .env
    chmod 600 .env
    ok "wrote .env (room: $ARG_ROOM)"
  elif [[ ! -f .env ]] && [[ -z ${UPSTASH_REDIS_REST_URL:-} ]]; then
    if [[ -t 0 ]]; then
      warn "no .env found — paste your Upstash REST credentials (console.upstash.com → Redis → Connect → REST)"
      read -rp "   UPSTASH_REDIS_REST_URL:   " url
      read -rsp "   UPSTASH_REDIS_REST_TOKEN: " token; echo
      read -rp "   Room name [general]:      " room
      printf 'UPSTASH_REDIS_REST_URL="%s"\nUPSTASH_REDIS_REST_TOKEN="%s"\nDUSKY_CHAT_ROOM="%s"\n' \
        "$url" "$token" "${room:-general}" > .env
      chmod 600 .env
      ok "wrote .env"
    else
      warn "no .env — building without a key (copy .env.example to .env first)"
    fi
  fi
  # (Re)install deps on first run or whenever package-lock.json changed (e.g. after git pull).
  if [[ ! -d node_modules/electron || package-lock.json -nt node_modules/.package-lock.json ]]; then
    step "Installing dependencies"
    npm ci --no-fund --no-audit
  fi
  rm -rf release/linux-unpacked release/linux-*-unpacked   # never install a stale build
  npm run build
  arch=$([[ $(uname -m) == aarch64 ]] && echo arm64 || echo x64)
  SRC="$HERE/release/linux-unpacked"
  [[ -d $SRC ]] || SRC="$HERE/release/linux-$arch-unpacked"
  [[ -x $SRC/dusky-chat ]] || die "build output not found"
  ok "built"
else
  die "run this from the dusky-chat source folder or an extracted release bundle"
fi

# Bundle install with keys given: store them as a per-user override (read before the bundled key).
if [[ -n $ARG_URL && $SRC == "$HERE/app" ]]; then
  mkdir -p "$CFG/dusky-chat"
  printf '{\n  "restUrl": "%s",\n  "restToken": "%s",\n  "room": "%s"\n}\n' \
    "${ARG_URL%/}" "$ARG_TOKEN" "$ARG_ROOM" > "$CFG/dusky-chat/config.json"
  chmod 600 "$CFG/dusky-chat/config.json"
  ok "keys saved to $CFG/dusky-chat/config.json"
fi

# ------------------------------------------------------------------ 2. stop old instance
UPDATING=0
[[ -x $PREFIX/app/dusky-chat ]] && UPDATING=1
if ((UPDATING)); then step "Updating $PREFIX"; else step "Installing to $PREFIX"; fi
systemctl --user stop dusky_chat.service >/dev/null 2>&1 || true
[[ -x $BIN/dusky-chat-toggle ]] && "$BIN/dusky-chat-toggle" quit >/dev/null 2>&1 || true
# wait for the old instance to exit (max ~5s), then force it
for _ in {1..25}; do pgrep -f "$PREFIX/app/dusky-chat" >/dev/null || break; sleep 0.2; done
pkill -f "$PREFIX/app/dusky-chat" 2>/dev/null || true
rm -f "${XDG_RUNTIME_DIR:-/tmp}/dusky-chat.sock"

mkdir -p "$PREFIX" "$BIN"
rm -rf "$PREFIX/app.new"
cp -a "$SRC" "$PREFIX/app.new"
rm -rf "$PREFIX/app"
mv "$PREFIX/app.new" "$PREFIX/app"
install -m755 "$PKG/dusky-chat" "$BIN/dusky-chat"
install -m755 "$PKG/dusky-chat-toggle" "$BIN/dusky-chat-toggle"
ok "app + launchers ($BIN/dusky-chat, dusky-chat-toggle)"

# Sandbox: if user namespaces are off and chrome-sandbox isn't setuid, the launcher adds --no-sandbox.
install -Dm644 "$PKG/dusky-chat.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/dusky-chat.svg"
install -Dm644 "$PKG/dusky_chat.desktop" "$HOME/.local/share/applications/dusky_chat.desktop"
command -v update-desktop-database >/dev/null && update-desktop-database -q "$HOME/.local/share/applications" 2>/dev/null || true
ok "desktop entry + icon"

# ------------------------------------------------------------------ 3. Hyprland
step "Hyprland: window rule + Ctrl+Super+C"
if [[ -f $HYPR/hyprland.lua ]]; then
  install -m644 "$PKG/dusky_chat.lua" "$HYPR/dusky_chat.lua"
  # Dusky keeps user edits in edit_here/; otherwise use the main config.
  target="$HYPR/hyprland.lua"
  [[ -f $HYPR/edit_here/hyprland.lua ]] && target="$HYPR/edit_here/hyprland.lua"
  if ! grep -q 'require, "dusky_chat"' "$target"; then
    printf '\n%s\npcall(require, "dusky_chat")\n' "$MARK" >> "$target"
  fi
  ok "lua: $HYPR/dusky_chat.lua (loaded from ${target/#$HOME/\~})"
elif [[ -f $HYPR/hyprland.conf ]]; then
  ver=$(hyprctl version 2>/dev/null | grep -oP 'Hyprland \K[0-9]+\.[0-9]+' | head -1 || true)
  minor=${ver#*.}
  if [[ -n $ver && ${ver%%.*} == 0 && $minor -lt 53 ]]; then
    install -m644 "$PKG/dusky_chat.legacy.conf" "$HYPR/dusky_chat.conf"
  else
    install -m644 "$PKG/dusky_chat.conf" "$HYPR/dusky_chat.conf"
  fi
  grep -q 'dusky_chat.conf' "$HYPR/hyprland.conf" ||
    printf '\n# dusky-chat\nsource = %s/dusky_chat.conf\n' "$HYPR" >> "$HYPR/hyprland.conf"
  ok "conf: $HYPR/dusky_chat.conf (Hyprland ${ver:-?})"
else
  warn "no Hyprland config found — bind Ctrl+Super+C to: $BIN/dusky-chat-toggle"
fi
hyprctl reload >/dev/null 2>&1 || true

# ------------------------------------------------------------------ 4. autostart (hidden, in background)
step "Autostart"
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  install -Dm644 "$PKG/dusky_chat.service" "$CFG/systemd/user/dusky_chat.service"
  systemctl --user daemon-reload
  systemctl --user enable dusky_chat.service >/dev/null 2>&1
  systemctl --user restart dusky_chat.service || warn "could not start the service now"
  ok "systemd user service dusky_chat.service (enabled)"
else
  warn "no systemd user session — add '$BIN/dusky-chat --hidden' to your autostart"
  nohup "$BIN/dusky-chat" --hidden >/dev/null 2>&1 &
fi

case ":$PATH:" in *":$BIN:"*) ;; *) warn "$BIN is not in PATH";; esac

((UPDATING)) && ok "updated — your username and settings were kept"
printf '\n%sDone.%s Press %sCtrl + Super + C%s to open the chat (Esc hides it).\n' \
  "$c_g" "$c_0" "$c_b" "$c_0"
sleep 1.5
"$BIN/dusky-chat-toggle" show >/dev/null 2>&1 || true
