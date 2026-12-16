#!/usr/bin/env bash
# Dusky Chat — uninstaller. Pass --purge to also delete your username/profile.
set -uo pipefail
CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
HYPR="$CFG/hypr"

systemctl --user disable --now dusky_chat.service >/dev/null 2>&1
"$HOME/.local/bin/dusky-chat-toggle" quit >/dev/null 2>&1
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

[[ ${1:-} == --purge ]] && rm -rf "$CFG/dusky-chat"
echo "Dusky Chat removed."
