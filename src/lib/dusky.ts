export type ChatMsg = {
  type: "msg";
  id: string;
  user: string;
  text: string;
  ts: number;
  pending?: boolean;
};

export type Profile = { username: string; createdAt: number };
export type Theme = { background?: string; foreground?: string };
export type Status = "connecting" | "online" | "error" | "unconfigured";

export type InitState = {
  profile: Profile | null;
  theme: Theme;
  status: Status;
  room: string;
  ttlMs: number;
  configured: boolean;
  version: string;
};

type Events = {
  status: { status: Status; detail: string | null };
  history: ChatMsg[];
  message: ChatMsg;
  typing: { user: string };
  join: { user: string };
  leave: { user: string };
  online: string[];
  theme: Theme;
  focus: boolean;
  shown: boolean;
};

export type DuskyApi = {
  init(): Promise<InitState>;
  setProfile(u: string): Promise<{ ok: boolean; error?: string; profile?: Profile }>;
  send(text: string): Promise<{ ok: boolean; error?: string; msg?: ChatMsg }>;
  sync(): Promise<boolean>;
  typing(): void;
  hide(): void;
  on<E extends keyof Events>(event: E, cb: (p: Events[E]) => void): () => void;
};

declare global {
  interface Window {
    dusky?: DuskyApi;
  }
}

/** Browser preview (npm run dev without Electron): a local loopback mock. */
function mock(): DuskyApi {
  const subs = new Map<string, Set<(p: unknown) => void>>();
  const emit = (e: string, p: unknown) => subs.get(e)?.forEach((cb) => cb(p));
  let profile: Profile | null = JSON.parse(localStorage.getItem("dc-profile") || "null");
  const now = Date.now();
  const seed: ChatMsg[] = [
    { type: "msg", id: "1", user: "rohan", text: "anyone up?", ts: now - 600_000 },
    { type: "msg", id: "2", user: "sita", text: "yep, just rice'd my hyprland again 😅", ts: now - 540_000 },
    { type: "msg", id: "3", user: "sita", text: "matugen colors are so good", ts: now - 530_000 },
  ];
  setTimeout(() => {
    emit("status", { status: "online", detail: null });
    emit("history", seed);
    emit("online", ["rohan", "sita", profile?.username].filter(Boolean));
  }, 300);
  return {
    init: async () => ({
      profile,
      theme: {},
      status: "connecting",
      room: "general",
      ttlMs: 30 * 60_000,
      configured: true,
      version: "dev",
    }),
    setProfile: async (u) => {
      profile = { username: u, createdAt: Date.now() };
      localStorage.setItem("dc-profile", JSON.stringify(profile));
      return { ok: true, profile };
    },
    send: async (text) => {
      const msg: ChatMsg = { type: "msg", id: crypto.randomUUID(), user: profile!.username, text, ts: Date.now() };
      setTimeout(() => emit("message", msg), 120);
      return { ok: true, msg };
    },
    sync: async () => true,
    typing: () => {},
    hide: () => {},
    on: (e, cb) => {
      if (!subs.has(e)) subs.set(e, new Set());
      subs.get(e)!.add(cb as (p: unknown) => void);
      return () => subs.get(e)!.delete(cb as (p: unknown) => void);
    },
  };
}

export const dusky: DuskyApi = window.dusky ?? mock();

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
