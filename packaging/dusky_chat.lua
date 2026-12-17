-- Dusky Chat — managed by dusky-chat/install.sh (removed by uninstall.sh)
-- Floating, pinned, bottom-left. Unlike the polkit rule there is no
-- stay_focused / dim_around, so it never traps focus.
hl.window_rule({
    name = "dusky_chat",
    match = { class = "^(dusky_chat|dusky-chat)$" },
    float = true,
    pin = true,
    size = {440, 560},
    move = {"20", "(monitor_h-window_h-20)"},
    workspace = "unset",
    focus_on_activate = true,
})

hl.bind(
    "SUPER + CTRL + C",
    hl.dsp.exec_cmd(os.getenv("HOME") .. "/.local/bin/dusky-chat-toggle"),
    { description = "Toggle Dusky Chat" }
)
