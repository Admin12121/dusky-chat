//! Dusky Chat: native shell.
//! Window toggling, the control socket, config/profile files, theme, notifications.
//! All chat logic (Upstash REST + live stream) lives in the web UI.

use serde_json::{json, Map, Value};
use std::io::{Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use std::{env, fs, thread};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

/// Upstash key etc., written by scripts/gen-config.mjs at build time.
const BAKED: &str = include_str!("../config.json");

static START_HIDDEN: AtomicBool = AtomicBool::new(false);
static QUITTING: AtomicBool = AtomicBool::new(false);

fn home() -> PathBuf {
    env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/tmp".into())
}

fn cfg_dir() -> PathBuf {
    if let Some(d) = env::var_os("DUSKY_CHAT_CONFIG_DIR") {
        return d.into();
    }
    env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config"))
        .join("dusky-chat")
}

fn socket_path() -> PathBuf {
    if let Some(p) = env::var_os("DUSKY_CHAT_SOCKET") {
        return p.into();
    }
    env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/tmp".into())
        .join("dusky-chat.sock")
}

fn read_json(path: PathBuf) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

/// Baked config, overridden by ~/.config/dusky-chat/config.json, overridden by env.
fn load_config() -> Value {
    let mut cfg: Map<String, Value> = serde_json::from_str(BAKED).unwrap_or_default();
    if let Value::Object(user) = read_json(cfg_dir().join("config.json")) {
        for (k, v) in user {
            if !v.is_null() && v != "" && k != "build" {
                cfg.insert(k, v);
            }
        }
    }
    for (var, key) in [
        ("UPSTASH_REDIS_REST_URL", "restUrl"),
        ("UPSTASH_REDIS_REST_TOKEN", "restToken"),
        ("DUSKY_CHAT_ROOM", "room"),
    ] {
        if let Ok(v) = env::var(var) {
            if !v.is_empty() {
                cfg.insert(key.into(), v.into());
            }
        }
    }
    if env::var("DUSKY_CHAT_DEBUG").is_ok_and(|v| v == "1") {
        cfg.insert("debug".into(), true.into());
    }
    if let Some(v) = env::var("DUSKY_CHAT_TTL_MINUTES").ok().and_then(|v| v.parse::<u64>().ok()) {
        cfg.insert("ttlMinutes".into(), v.into());
    }
    Value::Object(cfg)
}

/// foot's matugen colors, so the chat matches the terminal / polkit prompt.
fn read_theme() -> Value {
    let mut theme = Map::new();
    let txt = fs::read_to_string(home().join(".config/foot/foot-colors.ini")).unwrap_or_default();
    for line in txt.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let (k, v) = (k.trim(), v.trim());
        if (k == "background" || k == "foreground") && !theme.contains_key(k) {
            let hex: String = v.chars().take(6).collect();
            if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
                theme.insert(k.into(), format!("#{hex}").into());
            }
        }
    }
    Value::Object(theme)
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit("dc-theme", read_theme());
        let _ = app.emit("dc-shown", true);
    }
}

fn hide(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.hide();
        let _ = app.emit("dc-shown", false);
    }
}

fn toggle(app: &AppHandle) {
    if let Some(w) = window(app) {
        let visible = w.is_visible().unwrap_or(false);
        let focused = w.is_focused().unwrap_or(false);
        if visible && focused {
            hide(app)
        } else {
            show(app)
        }
    }
}

fn quit(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    // let the UI say goodbye (presence "leave") before exiting
    let _ = app.emit("dc-quit", ());
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(700));
        let _ = fs::remove_file(socket_path());
        app.exit(0);
    });
}

fn handle(app: &AppHandle, cmd: &str) {
    match cmd.trim() {
        "show" => show(app),
        "hide" => hide(app),
        "quit" => quit(app),
        "noop" => {}
        _ => toggle(app),
    }
}

/// `dusky-chat-toggle` (and a 2nd launch) talk to the running instance here.
fn serve_socket(app: AppHandle, listener: UnixListener) {
    thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let mut buf = [0u8; 64];
            let n = stream.read(&mut buf).unwrap_or(0);
            let _ = stream.write_all(b"ok\n");
            handle(&app, &String::from_utf8_lossy(&buf[..n]));
        }
    });
}

// ------------------------------------------------------------------ commands

#[tauri::command]
fn init() -> Value {
    json!({
        "config": load_config(),
        "profile": read_json(cfg_dir().join("profile.json")),
        "theme": read_theme(),
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
fn save_profile(profile: Value) -> Result<(), String> {
    let dir = cfg_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let txt = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
    fs::write(dir.join("profile.json"), txt).map_err(|e| e.to_string())
}

/// Called once the UI has painted, so the window never flashes empty.
#[tauri::command]
fn ready(app: AppHandle) {
    if !START_HIDDEN.load(Ordering::SeqCst) {
        show(&app);
    }
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide(&app);
}

/// One small notification, updated in place (no stacking, no buttons, no waiting process).
static NOTIFY_ID: Mutex<Option<String>> = Mutex::new(None);

#[tauri::command]
fn notify(title: String, body: String) {
    thread::spawn(move || {
        let mut cmd = Command::new("notify-send");
        cmd.args(["--app-name=Dusky Chat", "--print-id"]);
        if let Some(id) = NOTIFY_ID.lock().ok().and_then(|g| g.clone()) {
            cmd.arg(format!("--replace-id={id}"));
        }
        let out = cmd.arg(title).arg(body).stderr(Stdio::null()).output();
        if let Ok(out) = out {
            let id = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !id.is_empty() {
                if let Ok(mut g) = NOTIFY_ID.lock() {
                    *g = Some(id);
                }
            }
        }
    });
}

/// Debug log line (only sent when DUSKY_CHAT_DEBUG=1) → stderr / journalctl.
#[tauri::command]
fn log(msg: String) {
    eprintln!("[dusky-chat] {msg}");
}

#[tauri::command]
fn open_url(url: String) {
    if url.starts_with("https://") || url.starts_with("http://") {
        let _ = Command::new("xdg-open")
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}

// ------------------------------------------------------------------ main

pub fn run() {
    let args: Vec<String> = env::args().skip(1).collect();
    let flag = |f: &str| args.iter().any(|a| a == f);
    START_HIDDEN.store(flag("--hidden"), Ordering::SeqCst);

    // Already running? Hand the command over and leave.
    let sock = socket_path();
    if let Ok(mut s) = UnixStream::connect(&sock) {
        let cmd = ["--quit", "--hide", "--show", "--toggle"]
            .iter()
            .find(|f| flag(f))
            .map(|f| &f[2..])
            .unwrap_or(if flag("--hidden") { "noop" } else { "show" });
        let _ = s.write_all(cmd.as_bytes());
        return;
    }
    if flag("--quit") || flag("--hide") {
        return;
    }
    let _ = fs::remove_file(&sock);
    let listener = UnixListener::bind(&sock).expect("cannot bind control socket");
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&sock, fs::Permissions::from_mode(0o600));
    }

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            init, save_profile, ready, hide_window, notify, open_url, log
        ])
        .setup(move |app| {
            serve_socket(app.handle().clone(), listener);
            Ok(())
        })
        .on_window_event(|w, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    hide(w.app_handle());
                }
            }
            WindowEvent::Focused(f) => {
                let _ = w.app_handle().emit("dc-focus", *f);
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running dusky-chat");
}
