#!/usr/bin/env bash
# Dusky Chat: uninstaller.  --purge also deletes your username and saved key.
set -uo pipefail
CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
HYPR="$CFG/hypr"

systemctl --user disable --now dusky_chat.service >/dev/null 2>&1
"$HOME/.local/bin/dusky-chat-toggle" quit >/dev/null 2>&1
sleep 1
pkill -u "$UID" -x dusky-chat 2>/dev/null
rm -f "$CFG/systemd/user/dusky_chat.service"
systemctl --user daemon-reload >/dev/null 2>&1

rm -rf "$HOME/.local/share/dusky-chat"
rm -f "$HOME/.local/bin/dusky-chat" "$HOME/.local/bin/dusky-chat-toggle" \
      "$HOME/.local/share/applications/dusky_chat.desktop" \
      "$HOME/.local/share/icons/hicolor/scalable/apps/dusky-chat.svg"

rm -f "$HYPR/dusky_chat.lua" "$HYPR/dusky_chat.conf"
for f in "$HYPR/hyprland.lua" "$HYPR/edit_here/hyprland.lua"; do
  [[ -f $f ]] && sed -i '/^-- dusky-chat$/d; /pcall(require, "dusky_chat")/d' "$f"
done
[[ -f $HYPR/hyprland.conf ]] && sed -i '/^# dusky-chat$/d; /dusky_chat\.conf/d' "$HYPR/hyprland.conf"
hyprctl reload >/dev/null 2>&1

# notification style
rm -f "$CFG/mako/dusky-chat.ini"
[[ -f $CFG/mako/config ]] && sed -i '/^# dusky-chat$/d; /dusky-chat\.ini/d' "$CFG/mako/config" && makoctl reload >/dev/null 2>&1
if [[ -f $CFG/dunst/dunstrc ]]; then
  python3 - "$CFG/dunst/dunstrc" <<'PY' 2>/dev/null
import re, sys
p = sys.argv[1]; s = open(p).read()
s = re.sub(r"\n?# Dusky Chat notifications.*?\n\[dusky_chat\]\n(?:[ \t]+.*\n?)*", "\n", s, flags=re.S)
open(p, "w").write(s)
PY
  dunstctl reload >/dev/null 2>&1
fi

if [[ ${1:-} == --purge ]]; then
  rm -rf "$CFG/dusky-chat" "$HOME/.local/share/dusky.chat"
  echo "Dusky Chat removed (including username and key)."
else
  echo "Dusky Chat removed. Username + key kept in $CFG/dusky-chat (use --purge to delete)."
fi
