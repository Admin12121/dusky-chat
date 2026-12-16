// Dusky Chat — Electron main process.
// Realtime chat over Upstash Redis (TCP/TLS pub/sub), styled like Dusky Polkit.
"use strict";

const { app, BrowserWindow, ipcMain, Notification } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const Redis = require("ioredis");

const APP_ID = "dusky_chat"; // Wayland app_id / Hyprland window class
app.setName("dusky-chat"); // -> ~/.config/dusky-chat
app.commandLine.appendSwitch("class", APP_ID);
app.commandLine.appendSwitch("wayland-app-id", APP_ID);
if (!process.env.ELECTRON_OZONE_PLATFORM_HINT) {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
}

const argv = process.argv.slice(1);
const START_HIDDEN = argv.includes("--hidden");
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const SOCKET_PATH = path.join(
  process.env.XDG_RUNTIME_DIR || os.tmpdir(),
  "dusky-chat.sock",
);

// ---------------------------------------------------------------- single instance
if (!app.requestSingleInstanceLock({ argv })) {
  app.quit();
  process.exit(0);
}
app.on("second-instance", (_e, args) => {
  const a = args.join(" ");
  if (a.includes("--quit")) return app.quit();
  if (a.includes("--hide")) return hideWindow();
  if (a.includes("--show")) return showWindow();
  toggleWindow();
});

// ---------------------------------------------------------------- config
const USER_DIR = app.getPath("userData");
const PROFILE_FILE = path.join(USER_DIR, "profile.json");

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Accept either a redis(s):// URL or the REST url+token shown in the Upstash console. */
function toRedisUrl(c) {
  if (!c) return null;
  if (c.redisUrl) return c.redisUrl;
  const rest = c.restUrl || c.UPSTASH_REDIS_REST_URL;
  const token = c.restToken || c.UPSTASH_REDIS_REST_TOKEN;
  if (rest && token) {
    const host = new URL(rest).hostname;
    return `rediss://default:${encodeURIComponent(token)}@${host}:6379`;
  }
  return null;
}

function loadConfig() {
  const env = {
    redisUrl: process.env.DUSKY_CHAT_REDIS_URL,
    restUrl: process.env.UPSTASH_REDIS_REST_URL,
    restToken: process.env.UPSTASH_REDIS_REST_TOKEN,
    room: process.env.DUSKY_CHAT_ROOM,
  };
  const user = readJSON(path.join(USER_DIR, "config.json")); // per-user override
  const bundled = readJSON(path.join(__dirname, "config.json")); // baked in at build
  for (const c of [env, user, bundled]) {
    const url = toRedisUrl(c);
    if (url) {
      return {
        url,
        room: (c && c.room) || (bundled && bundled.room) || "general",
        ttlMin: Number((c && c.ttlMinutes) || (bundled && bundled.ttlMinutes)) || 30,
      };
    }
  }
  return { url: null, room: "general", ttlMin: 30 };
}

const CONFIG = loadConfig();
const K = {
  msgs: `dchat:${CONFIG.room}:chat`, // ZSET score=ts, messages older than TTL are dropped
  online: `dchat:${CONFIG.room}:online`,
  chan: `dchat:${CONFIG.room}:live`,
};
const HISTORY = 150;
const TTL_MS = CONFIG.ttlMin * 60_000; // chats vanish after this (default 30 min)

// ---------------------------------------------------------------- profile
let profile = readJSON(PROFILE_FILE);

function saveProfile(p) {
  fs.mkdirSync(USER_DIR, { recursive: true });
  fs.writeFileSync(PROFILE_FILE, JSON.stringify(p, null, 2));
  profile = p;
}

// ---------------------------------------------------------------- theme (foot / matugen)
function readTheme() {
  const theme = {};
  const file = path.join(os.homedir(), ".config/foot/foot-colors.ini");
  try {
    const txt = fs.readFileSync(file, "utf8");
    for (const line of txt.split("\n")) {
      const m = line.match(/^\s*(background|foreground)\s*=\s*([0-9a-fA-F]{6})/);
      if (m && !theme[m[1]]) theme[m[1]] = `#${m[2]}`;
    }
  } catch {}
  return theme;
}

let themeWatcher = null;
function watchTheme() {
  const dir = path.join(os.homedir(), ".config/foot");
  try {
    let t = null;
    themeWatcher = fs.watch(dir, (_ev, name) => {
      if (name && !String(name).startsWith("foot-colors")) return;
      clearTimeout(t);
      t = setTimeout(() => send("theme", readTheme()), 300);
    });
  } catch {}
}

// ---------------------------------------------------------------- window
let win = null;
let unread = 0;

function createWindow() {
  win = new BrowserWindow({
    width: 440,
    height: 560,
    minWidth: 320,
    minHeight: 300,
    show: false,
    frame: false,
    skipTaskbar: true,
    title: "Dusky Chat",
    backgroundColor: readTheme().background || "#1a110f",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.setMenu(null);
  win.on("focus", () => {
    unread = 0;
    send("focus", true);
  });
  win.on("blur", () => send("focus", false));
  win.on("close", (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      hideWindow();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) require("electron").shell.openExternal(url);
    return { action: "deny" };
  });

  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, "../dist/index.html"));

  win.once("ready-to-show", () => {
    if (!START_HIDDEN) showWindow();
  });
}

function showWindow() {
  if (!win) return;
  win.show();
  win.focus();
  unread = 0;
  send("shown", true);
  presence.bump();
}
function hideWindow() {
  if (!win) return;
  win.hide();
  send("shown", false);
}
function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) hideWindow();
  else showWindow();
}

function send(ch, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(`dc:${ch}`, payload);
}

// ---------------------------------------------------------------- toggle socket
// `dusky-chat-toggle` writes one word here; far faster than starting a 2nd Electron.
function startSocket() {
  try {
    fs.unlinkSync(SOCKET_PATH);
  } catch {}
  const server = net.createServer((c) => {
    c.setEncoding("utf8");
    c.on("data", (d) => {
      const cmd = String(d).trim();
      if (cmd === "show") showWindow();
      else if (cmd === "hide") hideWindow();
      else if (cmd === "quit") app.quit();
      else toggleWindow();
      c.end("ok\n");
    });
    c.on("error", () => {});
  });
  server.on("error", (e) => console.error("[socket]", e.message));
  server.listen(SOCKET_PATH, () => fs.chmodSync(SOCKET_PATH, 0o600));
  app.on("will-quit", () => {
    server.close();
    try {
      fs.unlinkSync(SOCKET_PATH);
    } catch {}
  });
}

// ---------------------------------------------------------------- redis
let db = null; // commands
let sub = null; // subscriber
let status = CONFIG.url ? "connecting" : "unconfigured";

function setStatus(s, detail) {
  status = s;
  send("status", { status: s, detail: detail || null });
}

function connect() {
  if (!CONFIG.url) return setStatus("unconfigured");
  const opts = {
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
    retryStrategy: (n) => Math.min(n * 500, 8000),
    keepAlive: 30000,
  };
  db = new Redis(CONFIG.url, opts);
  sub = new Redis(CONFIG.url, opts);

  db.on("error", (e) => setStatus("error", e.message));
  db.on("reconnecting", () => setStatus("connecting"));
  db.on("ready", async () => {
    setStatus("online");
    await loadHistory();
    presence.bump(true);
  });

  sub.on("error", () => {});
  sub.on("ready", () => sub.subscribe(K.chan).catch(() => {}));
  sub.on("message", (_ch, raw) => {
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    onEvent(ev);
  });
}

async function loadHistory() {
  try {
    const rows = (
      await db.zrevrangebyscore(K.msgs, "+inf", Date.now() - TTL_MS, "LIMIT", 0, HISTORY)
    ).reverse();
    const msgs = rows
      .map((r) => {
        try {
          return JSON.parse(r);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    send("history", msgs);
  } catch (e) {
    setStatus("error", e.message);
  }
}

function onEvent(ev) {
  if (!ev || typeof ev !== "object") return;
  if (ev.type === "msg") {
    send("message", ev);
    const mine = profile && ev.user === profile.username;
    if (!mine && (!win || !win.isVisible() || !win.isFocused())) {
      unread++;
      notify(ev);
    }
  } else if (ev.type === "typing" || ev.type === "join" || ev.type === "leave") {
    if (!profile || ev.user !== profile.username) send(ev.type, ev);
  }
}

function notify(ev) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: `Dusky Chat · ${ev.user}`,
    body: String(ev.text).slice(0, 240),
    silent: false,
  });
  n.on("click", () => showWindow());
  n.show();
}

// Presence: a sorted set of username -> last-seen. Heartbeats are sparse to stay
// well inside Upstash's free tier (each one is 3 commands).
const presence = (() => {
  let timer = null;
  let last = 0;
  async function beat() {
    if (!db || status !== "online" || !profile) return;
    last = Date.now();
    try {
      const now = Date.now();
      const [, , [, users]] = await db
        .multi()
        .zadd(K.online, now, profile.username)
        .zremrangebyscore(K.online, "-inf", now - 6 * 60_000)
        .zrange(K.online, 0, -1)
        .exec();
      send("online", users || []);
    } catch {}
  }
  function schedule() {
    clearTimeout(timer);
    const visible = win && win.isVisible();
    timer = setTimeout(() => {
      beat();
      schedule();
    }, visible ? 60_000 : 4 * 60_000);
  }
  return {
    bump(announce) {
      if (Date.now() - last > 20_000 || announce) beat();
      if (announce) publish({ type: "join", user: profile && profile.username });
      schedule();
    },
    async leave() {
      if (!db || !profile) return;
      try {
        await Promise.race([
          db.multi().zrem(K.online, profile.username).publish(
            K.chan, JSON.stringify({ type: "leave", user: profile.username }),
          ).exec(),
          new Promise((r) => setTimeout(r, 800)),
        ]);
      } catch {}
    },
  };
})();

function publish(ev) {
  if (!db || status !== "online" || !ev.user) return;
  db.publish(K.chan, JSON.stringify(ev)).catch(() => {});
}

// ---------------------------------------------------------------- ipc
ipcMain.handle("dc:init", () => ({
  profile,
  theme: readTheme(),
  status,
  room: CONFIG.room,
  ttlMs: TTL_MS,
  configured: Boolean(CONFIG.url),
  version: app.getVersion(),
}));

ipcMain.handle("dc:setProfile", async (_e, raw) => {
  const username = String(raw || "").trim().replace(/\s+/g, "_").slice(0, 24);
  if (!/^[\p{L}\p{N}_.\-]{2,24}$/u.test(username)) {
    return { ok: false, error: "2–24 chars: letters, numbers, _ . -" };
  }
  const old = profile && profile.username;
  if (old && old !== username && db) db.zrem(K.online, old).catch(() => {});
  saveProfile({ username, createdAt: (profile && profile.createdAt) || Date.now() });
  presence.bump(true);
  return { ok: true, profile };
});

ipcMain.handle("dc:send", async (_e, raw) => {
  const text = String(raw || "").replace(/\s+$/, "").slice(0, 2000);
  if (!text.trim() || !profile) return { ok: false };
  if (!db || status !== "online") return { ok: false, error: "offline" };
  const msg = {
    type: "msg",
    id: crypto.randomUUID(),
    user: profile.username,
    text,
    ts: Date.now(),
  };
  const json = JSON.stringify(msg);
  try {
    await db
      .multi()
      .zadd(K.msgs, msg.ts, json)
      .zremrangebyscore(K.msgs, "-inf", msg.ts - TTL_MS)
      .pexpire(K.msgs, TTL_MS) // whole room disappears 30 min after the last message
      .publish(K.chan, json)
      .exec();
    return { ok: true, msg };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Renderer (re)mounted: replay state it may have missed.
ipcMain.handle("dc:sync", async () => {
  send("status", { status, detail: null });
  if (db && status === "online") {
    await loadHistory();
    presence.bump(true);
  }
  return true;
});

ipcMain.on("dc:typing", () => publish({ type: "typing", user: profile && profile.username }));
ipcMain.on("dc:hide", () => hideWindow());

// ---------------------------------------------------------------- lifecycle
app.whenReady().then(() => {
  createWindow();
  startSocket();
  watchTheme();
  connect();
});

app.on("before-quit", async (e) => {
  if (app.isQuitting) return;
  app.isQuitting = true;
  e.preventDefault();
  await presence.leave();
  if (themeWatcher) themeWatcher.close();
  try {
    db && db.disconnect();
    sub && sub.disconnect();
  } catch {}
  app.quit();
});

app.on("window-all-closed", () => {}); // keep running in background
