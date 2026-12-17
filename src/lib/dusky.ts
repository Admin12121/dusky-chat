// Dusky Chat engine: Upstash REST + live stream (SSE), presence, outbox, unread, notifications.
// The native side (src-tauri) only owns the window, files and the toggle socket.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type ChatMsg = {
  type: "msg";
  id: string;
  user: string;
  sid?: string;
  text: string;
  ts: number;
  status?: "sending" | "queued";
};
export type Profile = { username: string; createdAt: number; muted?: boolean };
export type Theme = { background?: string; foreground?: string };
export type Status = "connecting" | "online" | "unconfigured";
type Config = {
  debug?: boolean;
  restUrl?: string;
  restToken?: string;
  room: string;
  ttlMinutes: number;
  build: number;
};

type Events = {
  status: Status;
  history: ChatMsg[];
  message: ChatMsg;
  typing: string;
  online: string[];
  unread: number;
  update: boolean;
  shown: boolean;
  focus: boolean;
};

const NAME_RE = /^[\p{L}\p{N}_.-]{2,24}$/u;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ Upstash REST */

class Upstash {
  private url: string;
  private auth: string;
  constructor(url: string, token: string) {
    this.url = url.replace(/\/$/, "");
    this.auth = `Bearer ${token}`;
  }
  private async post(path: string, body: unknown, keepalive = false) {
    // every request has a deadline: a silently dead connection must fail, not hang
    const r = await fetch(this.url + path, {
      method: "POST",
      headers: { Authorization: this.auth },
      body: JSON.stringify(body),
      keepalive,
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  async cmd(args: (string | number)[], keepalive = false): Promise<unknown> {
    const r = await this.post("", args.map(String), keepalive);
    if (r.error) throw new Error(r.error);
    return r.result;
  }
  async pipe(cmds: (string | number)[][]): Promise<unknown[]> {
    const rs: { result?: unknown; error?: string }[] = await this.post(
      "/pipeline",
      cmds.map((c) => c.map(String)),
    );
    return rs.map((r) => {
      if (r.error) throw new Error(r.error);
      return r.result;
    });
  }
  /** Resolves when the stream ends; throws on network error. */
  /**
   * Flush dead pooled connections: a few parallel, unauthenticated GETs (instant 401,
   * costs no commands). Any that hang on a dead socket get aborted, which closes it.
   */
  async flush() {
    await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        fetch(`${this.url}/`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(4000) }),
      ),
    );
  }

  async subscribe(channel: string, onOpen: () => void, onMessage: (raw: string) => void, signal: AbortSignal) {
    // no "subscribe" confirmation within 6s → give up (don't hang on a dead connection)
    const ctrl = new AbortController();
    const kill = () => ctrl.abort();
    signal.addEventListener("abort", kill);
    let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(kill, 6000);
    const opened = () => {
      clearTimeout(deadline);
      deadline = undefined;
      onOpen();
    };
    try {
      return await this.stream(channel, opened, onMessage, ctrl.signal);
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", kill);
    }
  }

  private async stream(channel: string, onOpen: () => void, onMessage: (raw: string) => void, signal: AbortSignal) {
    const r = await fetch(`${this.url}/subscribe/${encodeURIComponent(channel)}`, {
      method: "POST",
      headers: { Authorization: this.auth, Accept: "text/event-stream" },
      signal,
    });
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6); // "<kind>,<channel>,<payload>"
        const c1 = data.indexOf(",");
        const c2 = data.indexOf(",", c1 + 1);
        const kind = data.slice(0, c1);
        if (kind === "subscribe") onOpen();
        else if (kind === "message") onMessage(data.slice(c2 + 1));
      }
    }
  }
}

/* ------------------------------------------------------------------ engine */

let DEBUG = false;
const dbg = (...a: unknown[]) => {
  if (DEBUG) void invoke("log", { msg: `${new Date().toISOString().slice(11, 19)} ${a.join(" ")}` });
};

class Engine {
  config!: Config;
  profile: Profile | null = null;
  theme: Theme = {};
  status: Status = "connecting";
  readonly sid = crypto.randomUUID().slice(0, 8); // this app run (same name twice is fine)

  private rest: Upstash | null = null;
  private subs = new Map<keyof Events, Set<(p: never) => void>>();
  private roster = new Map<string, { user: string; seen: number }>();
  private outbox: ChatMsg[] = [];
  private unread = 0;
  private visible = false;
  private focused = false;
  private started = false;
  private quitting = false;
  private lastRollCall = 0;
  private abort: AbortController | null = null;
  // connection health: a stream can die silently (suspend, wifi change) and look "connected"
  private lastData = 0; // last byte seen on the live stream
  private pingAt = 0;
  private forceSync = false;
  private forceRoll = false;
  // notification coalescing: one notification, updated in place, until you look
  private pending: { user: string; text: string; mention: boolean }[] = [];

  private get K() {
    const r = this.config.room;
    return { msgs: `dchat:${r}:chat`, chan: `dchat:${r}:live`, build: `dchat:${r}:build` };
  }
  get ttlMs() {
    return (this.config.ttlMinutes || 30) * 60_000;
  }

  on<E extends keyof Events>(event: E, cb: (p: Events[E]) => void): () => void {
    if (!this.subs.has(event)) this.subs.set(event, new Set());
    this.subs.get(event)!.add(cb as (p: never) => void);
    return () => this.subs.get(event)!.delete(cb as (p: never) => void);
  }
  private emit<E extends keyof Events>(event: E, payload: Events[E]) {
    this.subs.get(event)?.forEach((cb) => (cb as (p: Events[E]) => void)(payload));
  }

  async init() {
    const s = await invoke<{ config: Config; profile: Profile | null; theme: Theme }>("init");
    this.config = s.config;
    DEBUG = !!s.config.debug;
    this.profile = s.profile && s.profile.username ? s.profile : null;
    this.theme = s.theme;
    applyTheme(s.theme);
    if (s.config.restUrl && s.config.restToken) this.rest = new Upstash(s.config.restUrl, s.config.restToken);
    else this.status = "unconfigured";

    listen<Theme>("dc-theme", (e) => applyTheme(e.payload));
    listen<boolean>("dc-shown", (e) => {
      this.visible = e.payload;
      if (e.payload) {
        this.clearUnread();
        this.pending = [];
        // been quiet a while? make sure the stream is really alive before you read
        if (Date.now() - this.lastData > 60_000) this.ping();
        // refresh "who's online" when you look, at most every 3 min
        if (Date.now() - this.lastRollCall > 180_000) this.rollCall();
      }
      this.emit("shown", e.payload);
    });
    listen<boolean>("dc-focus", (e) => {
      this.focused = e.payload;
      if (e.payload) {
        this.visible = true;
        this.clearUnread();
      }
      this.emit("focus", e.payload);
    });
    listen("dc-quit", () => {
      this.quitting = true;
      if (this.profile) this.publish({ type: "leave", user: this.profile.username }, true);
      this.abort?.abort();
    });
    window.addEventListener("online", () => this.abort?.abort()); // reconnect right away
    return s;
  }

  /** Start the live connection (after we have a username). */
  start() {
    if (this.started || !this.rest) return;
    this.started = true;
    void this.loop();
    setInterval(() => this.flushOutbox(), 15_000);
    this.watchdog();
  }

  /** Free sleep detection + a rare self-ping when the room has been silent (~4–5 min). */
  private watchdog() {
    let tick = Date.now();
    let idleLimit = 240_000 + Math.random() * 60_000; // jitter: usually one client pings for everyone
    setInterval(() => {
      const now = Date.now();
      if (now - tick > 30_000) this.reconnect(true); // the machine slept
      tick = now;
      if (this.status === "online" && now - this.lastData > idleLimit) {
        idleLimit = 240_000 + Math.random() * 60_000;
        this.ping();
      }
    }, 10_000);
  }

  /** Publish a ping to ourselves; if it doesn't come back in 6s the stream is dead. */
  private ping() {
    if (!this.rest || this.status !== "online" || Date.now() - this.pingAt < 10_000) return;
    const at = (this.pingAt = Date.now());
    dbg("ping");
    this.publish({ type: "ping", user: this.profile?.username ?? "" });
    setTimeout(() => {
      if (this.lastData < at) this.reconnect(false);
    }, 6000);
  }

  private reconnect(slept: boolean) {
    dbg("reconnect", slept ? "(slept)" : "(dead stream)");
    this.forceSync = true;
    if (slept) this.forceRoll = true;
    this.abort?.abort();
  }

  private setStatus(s: Status) {
    if (this.status === s) return;
    this.status = s;
    this.emit("status", s);
  }

  private async loop() {
    let backoff = 1000;
    let first = true;
    let downSince = 0;
    while (!this.quitting) {
      const ctrl = new AbortController();
      this.abort = ctrl;
      if (downSince || this.forceSync) {
        dbg("flush");
        await this.rest!.flush(); // clear dead sockets first
      }
      dbg("subscribe");
      try {
        await this.rest!.subscribe(
          this.K.chan,
          () => {
            dbg("stream open");
            backoff = 1000;
            this.lastData = Date.now();
            this.setStatus("online");
            const gap = downSince ? Date.now() - downSince : Infinity;
            // only re-fetch / re-announce when we were actually away
            if (first || gap > 3000 || this.forceSync) void this.sync();
            if (first || gap > 60_000 || this.forceRoll) this.rollCall();
            this.forceSync = this.forceRoll = false;
            first = false;
            downSince = 0;
            void this.flushOutbox();
          },
          (raw) => this.onRaw(raw),
          ctrl.signal,
        );
        dbg("stream ended");
      } catch (e) {
        dbg("stream error", String(e));
      }
      if (this.quitting) return;
      if (!downSince) downSince = Date.now();
      // a cleanly closed stream reconnects at once; errors back off
      if (Date.now() - downSince > 1500) this.setStatus("connecting");
      await sleep(ctrl.signal.aborted ? 200 : backoff);
      backoff = Math.min(backoff * 2, 15_000);
    }
  }

  /** History (last ttl) + "is there a newer build?" in one request. */
  private async sync() {
    const K = this.K;
    try {
      const [rows, remote] = (await this.rest!.pipe([
        ["ZREVRANGEBYSCORE", K.msgs, "+inf", Date.now() - this.ttlMs, "LIMIT", 0, 150],
        ["GET", K.build],
      ])) as [string[], string | null];
      const msgs = rows
        .map((r) => {
          try {
            return JSON.parse(r) as ChatMsg;
          } catch {
            return null;
          }
        })
        .filter((m): m is ChatMsg => !!m)
        .reverse();
      this.emit("history", msgs);
      const mine = Number(this.config.build) || 0;
      const theirs = Number(remote) || 0;
      if (theirs > mine) this.emit("update", true);
      else if (mine > theirs) void this.rest!.cmd(["SET", K.build, mine]).catch(() => {});
    } catch {
      /* next reconnect retries */
    }
  }

  private onRaw(raw: string) {
    this.lastData = Date.now();
    let ev: { type?: string; user?: string; sid?: string; text?: string };
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    if (!ev || typeof ev.user !== "string") return;
    const fromMe = ev.sid === this.sid;
    if (ev.sid && ev.type !== "leave") this.touch(ev.sid, ev.user);

    switch (ev.type) {
      case "msg": {
        const m = ev as ChatMsg;
        this.emit("message", m);
        if (fromMe) break;
        if (!(this.visible && this.focused)) {
          this.unread++;
          this.emit("unread", this.unread);
        }
        // notify only while the chat is hidden (when it's open, the badge is enough)
        if (!this.visible) {
          const mention = this.mentionsMe(m.text);
          if (!this.profile?.muted || mention) this.notify({ user: m.user, text: m.text, mention });
        }
        break;
      }
      case "typing":
        if (!fromMe) this.emit("typing", ev.user);
        break;
      case "hello":
        // someone (re)joined and asked who's here: answer once, with jitter
        if (!fromMe && this.profile) {
          setTimeout(() => this.publish({ type: "here", user: this.profile!.username }), 150 + Math.random() * 1200);
        }
        break;
      case "leave":
        if (ev.sid) this.roster.delete(ev.sid);
        this.emitOnline();
        break;
    }
  }

  /** One small notification, replaced in place: "rohan" / "hey" → "rohan, sita" / "3 new · sita: …" */
  private notify(n: { user: string; text: string; mention: boolean }) {
    this.pending.push(n);
    const users = [...new Set(this.pending.map((p) => p.user))];
    const short = n.text.replace(/\s+/g, " ").trim();
    const clip = short.length > 80 ? `${short.slice(0, 79)}…` : short;
    const title = n.mention
      ? `${n.user} mentioned you`
      : users.length > 2
        ? `${users.slice(0, 2).join(", ")} +${users.length - 2}`
        : users.join(", ");
    const body = this.pending.length > 1 ? `${this.pending.length} new · ${n.user}: ${clip}` : clip;
    void invoke("notify", { title, body });
  }

  private touch(sid: string, user: string) {
    const had = this.roster.get(sid);
    this.roster.set(sid, { user, seen: Date.now() });
    if (!had || had.user !== user) this.emitOnline();
  }

  private emitOnline() {
    const names = new Set([...this.roster.values()].map((r) => r.user));
    if (this.profile) names.add(this.profile.username);
    this.emit("online", [...names].sort());
  }

  /** "Who's here?": everyone answers; whoever doesn't within 5s is gone. */
  private rollCall() {
    if (!this.profile || this.status !== "online") return;
    const start = Date.now();
    this.lastRollCall = start;
    this.publish({ type: "hello", user: this.profile.username });
    setTimeout(() => {
      for (const [sid, r] of this.roster) if (r.seen < start && sid !== this.sid) this.roster.delete(sid);
      this.emitOnline();
    }, 5000);
  }

  private publish(ev: Record<string, unknown>, keepalive = false) {
    if (!this.rest) return;
    const body = JSON.stringify({ ...ev, sid: this.sid });
    void this.rest.cmd(["PUBLISH", this.K.chan, body], keepalive).catch(() => {});
  }

  typing() {
    if (this.profile && this.status === "online") this.publish({ type: "typing", user: this.profile.username });
  }

  /* ---- sending, with an outbox that survives drops ---- */

  async send(text: string) {
    if (!this.profile) return;
    const msg: ChatMsg = {
      type: "msg",
      id: crypto.randomUUID(),
      user: this.profile.username,
      sid: this.sid,
      text: text.slice(0, 2000),
      ts: Date.now(),
    };
    this.emit("message", { ...msg, status: "sending" });
    if (!(await this.deliver(msg))) {
      this.outbox.push(msg);
      this.emit("message", { ...msg, status: "queued" });
    }
  }

  private async deliver(msg: ChatMsg) {
    if (!this.rest || this.status !== "online") return false;
    const json = JSON.stringify(msg);
    const K = this.K;
    try {
      await this.rest.pipe([
        ["ZADD", K.msgs, msg.ts, json],
        ["ZREMRANGEBYSCORE", K.msgs, "-inf", Date.now() - this.ttlMs],
        ["PEXPIRE", K.msgs, this.ttlMs], // the room is wiped 30 min after its last message
        ["PUBLISH", K.chan, json],
      ]);
      this.emit("message", msg);
      return true;
    } catch {
      return false;
    }
  }

  private flushing = false;
  private async flushOutbox() {
    if (this.flushing || !this.outbox.length || this.status !== "online") return;
    this.flushing = true;
    try {
      while (this.outbox.length) {
        const m = this.outbox[0];
        if (Date.now() - m.ts > this.ttlMs) {
          this.outbox.shift(); // would expire anyway
          continue;
        }
        if (!(await this.deliver(m))) break;
        this.outbox.shift();
      }
    } finally {
      this.flushing = false;
    }
  }

  /* ---- profile ---- */

  async setUsername(raw: string): Promise<string | null> {
    const username = raw.trim().replace(/\s+/g, "_");
    if (!NAME_RE.test(username)) return "2–24 chars: letters, numbers, _ . -";
    const prev = this.profile;
    this.profile = { ...(prev ?? { createdAt: Date.now() }), username };
    await invoke("save_profile", { profile: this.profile });
    if (prev && prev.username !== username) this.rollCall();
    this.emitOnline();
    return null;
  }

  async setMuted(muted: boolean) {
    if (!this.profile) return;
    this.profile = { ...this.profile, muted };
    await invoke("save_profile", { profile: this.profile });
  }

  mentionsMe(text: string) {
    if (!this.profile) return false;
    const me = this.profile.username.toLowerCase();
    return [...text.matchAll(MENTION_RE)].some((m) => m[1].toLowerCase() === me);
  }

  clearUnread() {
    if (this.unread) {
      this.unread = 0;
      this.emit("unread", 0);
    }
  }

  hide() {
    void invoke("hide_window");
  }
  ready() {
    void invoke("ready");
  }
  openUrl(url: string) {
    void invoke("open_url", { url });
  }
}

export const MENTION_RE = /@([\p{L}\p{N}_.-]{2,24})/gu;
export const dusky = new Engine();

/* ------------------------------------------------------------------ helpers */

const PALETTE = [
  "#89b4fa", "#a6e3a1", "#f9e2af", "#f5c2e7", "#94e2d5",
  "#fab387", "#cba6f7", "#89dceb", "#f38ba8", "#b4befe",
];
export function userColor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function applyTheme(t: Theme) {
  const root = document.documentElement.style;
  if (t.background) root.setProperty("--dc-bg", t.background);
  if (t.foreground) root.setProperty("--dc-fg", t.foreground);
}
