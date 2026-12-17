import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Terrain } from "@lucasmarkes/hairline/react";
import { ChatConversation } from "@/components/chat/chat-conversation";
import { ChatMessage } from "@/components/chat/chat-message";
import { ChatDatePill } from "@/components/chat/chat-date-pill";
import { ChatTypingIndicator } from "@/components/chat/chat-typing-indicator";
import { useChatScroll } from "@/components/chat/hooks/use-chat-scroll";
import { cn } from "@/lib/utils";
import { dusky, MENTION_RE, userColor, type ChatMsg, type Profile, type Status } from "@/lib/dusky";

/* ------------------------------------------------------------------ shell */

/** The Dusky Polkit look: a rounded box with the title cut into the top border. */
function Panel({ title, right, children, className }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("relative mt-2 min-h-0 min-w-0 rounded-md border border-dc-accent pt-3", className)}>
      <h1 className="absolute -top-[0.7rem] left-1/2 flex -translate-x-1/2 items-center bg-background px-2 leading-5 font-normal whitespace-nowrap text-dc-accent select-none">
        {title}
      </h1>
      {right && (
        <div className="absolute -top-[0.6rem] right-3 bg-background px-1.5 text-[11px] leading-4 text-muted-foreground select-none">
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col gap-2 px-2 pt-0.5 pb-3" onKeyDown={(e) => e.key === "Escape" && dusky.hide()}>
      {children}
    </div>
  );
}

/** "User: ▏" style prompt line, like the polkit password prompt. */
function PromptLine({
  label,
  value,
  onChange,
  onSubmit,
  multiline,
  inputRef,
}: {
  label: ReactNode;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  multiline?: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const local = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? local;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value, ref]);
  return (
    <label className="flex items-start gap-1 leading-5">
      <span className="shrink-0 whitespace-pre select-none">{label}</span>
      <textarea
        ref={ref}
        autoFocus
        rows={1}
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !(multiline && e.shiftKey)) {
            e.preventDefault();
            onSubmit();
          }
        }}
        className="min-w-0 flex-1 resize-none bg-transparent leading-5 caret-foreground outline-none"
      />
    </label>
  );
}

/* ------------------------------------------------------------------ onboarding */

function Onboarding({ onDone, configured }: { onDone: () => void; configured: boolean }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const e = await dusky.setUsername(name);
    if (e) setErr(e);
    else onDone();
  };
  return (
    <Shell>
      <Panel title="Dusky Chat" className="px-4 pb-3">
        <p className="leading-5">A username is required to join the chat.</p>
        <p className="mt-4 leading-5 text-muted-foreground">No account, no password. Pick a name your friends will see.</p>
        {!configured && (
          <p className="mt-3 leading-5 text-destructive">No Upstash key. Run ./install.sh &lt;url&gt; &lt;token&gt;</p>
        )}
      </Panel>
      <PromptLine label="User: " value={name} onChange={(v) => (setErr(null), setName(v))} onSubmit={submit} />
      {err && <p className="text-destructive">{err}</p>}
    </Shell>
  );
}

/* ------------------------------------------------------------------ message text: links + @mentions */

const TOKEN_RE = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])|@([\p{L}\p{N}_.-]{2,24})/gu;

function RichText({ text, me }: { text: string; me: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const i = m.index ?? 0;
    if (i > last) parts.push(text.slice(last, i));
    if (m[1]) {
      const url = m[1];
      parts.push(
        <a
          key={i}
          href={url}
          onClick={(e) => {
            e.preventDefault();
            dusky.openUrl(url);
          }}
          className="text-dc-accent underline decoration-dc-accent/40 underline-offset-2 hover:decoration-dc-accent"
        >
          {url}
        </a>,
      );
    } else {
      const isMe = m[2].toLowerCase() === me.toLowerCase();
      parts.push(
        <span
          key={i}
          className={cn("rounded px-0.5 font-semibold", isMe && "bg-dc-accent/25")}
          style={{ color: isMe ? "var(--dc-accent)" : userColor(m[2]) }}
        >
          @{m[2]}
        </span>,
      );
    }
    last = i + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/* ------------------------------------------------------------------ chat */

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayLabel = (ts: number) => {
  const d = new Date(ts).toDateString();
  if (d === new Date().toDateString()) return "Today";
  if (d === new Date(Date.now() - 864e5).toDateString()) return "Yesterday";
  return dayFmt.format(ts);
};

function Avatar({ name }: { name: string }) {
  const c = userColor(name);
  return (
    <div
      className="flex size-7 items-center justify-center rounded-full text-[11px] font-bold uppercase"
      style={{ background: `color-mix(in oklab, ${c} 22%, transparent)`, color: c }}
    >
      {[...name][0]}
    </div>
  );
}

const sortMsgs = (a: ChatMsg, b: ChatMsg) => a.ts - b.ts;

function Chat({ profile, setProfile }: { profile: Profile; setProfile: (p: Profile) => void }) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<Status>(dusky.status);
  const [online, setOnline] = useState<string[]>([profile.username]);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [unread, setUnread] = useState(0);
  const [update, setUpdate] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const loadedRef = useRef(false);
  const ttl = dusky.ttlMs;
  const ttlMin = Math.round(ttl / 60_000);

  const scroll = useChatScroll({ itemCount: msgs.length });

  const upsert = useCallback((m: ChatMsg) => {
    setMsgs((prev) => {
      const i = prev.findIndex((p) => p.id === m.id);
      if (i === -1) return [...prev, m].sort(sortMsgs).slice(-400);
      if (!prev[i].status) return prev; // already confirmed; ignore late status updates
      const next = prev.slice();
      next[i] = m;
      return next;
    });
    setTyping((t) => {
      if (!(m.user in t)) return t;
      const { [m.user]: _, ...rest } = t;
      return rest;
    });
  }, []);

  useEffect(() => {
    const offs = [
      dusky.on("status", setStatus),
      dusky.on("history", (h) => {
        setMsgs((prev) => {
          // union by id: history fills gaps, never drops what arrived live meanwhile
          const byId = new Map(prev.map((m) => [m.id, m]));
          for (const m of h) {
            const cur = byId.get(m.id);
            if (!cur || cur.status) byId.set(m.id, m);
          }
          const cutoff = Date.now() - dusky.ttlMs;
          return [...byId.values()].filter((m) => m.ts >= cutoff || m.status).sort(sortMsgs).slice(-400);
        });
        if (!loadedRef.current) scroll.resetScroll(true);
        loadedRef.current = true;
        setLoaded(true);
      }),
      dusky.on("message", (m) => {
        setFresh((f) => (f.has(m.id) ? f : new Set(f).add(m.id)));
        upsert(m);
      }),
      dusky.on("online", setOnline),
      dusky.on("typing", (user) => setTyping((t) => ({ ...t, [user]: Date.now() + 4000 }))),
      dusky.on("unread", setUnread),
      dusky.on("update", setUpdate),
      dusky.on("shown", (v) => v && setTimeout(() => inputRef.current?.focus(), 30)),
      dusky.on("focus", (v) => v && inputRef.current?.focus()),
    ];
    dusky.start();
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upsert]);

  // chats live for ttl (30 min): drop expired ones from view
  useEffect(() => {
    const prune = () => {
      const cutoff = Date.now() - ttl;
      setMsgs((cur) => (cur.some((m) => m.ts < cutoff && !m.status) ? cur.filter((m) => m.ts >= cutoff || m.status) : cur));
    };
    prune();
    const t = setInterval(prune, 15_000);
    return () => clearInterval(t);
  }, [ttl]);

  // expire typing indicators
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = setTimeout(() => {
      const now = Date.now();
      setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, exp]) => exp > now)));
    }, 1000);
    return () => clearTimeout(t);
  }, [typing]);

  const typers = Object.keys(typing);

  const command = async (text: string): Promise<boolean> => {
    const [cmd, ...rest] = text.split(/\s+/);
    switch (cmd) {
      case "/nick": {
        const err = await dusky.setUsername(rest.join(" "));
        if (err) setNote(err);
        else {
          setProfile(dusky.profile!);
          setNote(`you are now ${dusky.profile!.username}`);
        }
        return true;
      }
      case "/mute":
      case "/unmute": {
        const muted = cmd === "/mute";
        await dusky.setMuted(muted);
        setProfile(dusky.profile!);
        setNote(muted ? "muted: only @mentions will notify you" : "notifications on");
        return true;
      }
      case "/clear":
        setMsgs([]);
        return true;
      case "/help":
        setNote(`/nick <name> · /mute · /unmute · /clear · @name to mention · msgs vanish after ${ttlMin} min`);
        return true;
    }
    return false;
  };

  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setNote(null);
    if (text.startsWith("/") && (await command(text))) return;
    scroll.scrollToLatest();
    await dusky.send(text);
  };

  const onDraft = (v: string) => {
    setDraft(v);
    setNote(null);
    const now = Date.now();
    if (v && !v.startsWith("/") && now - lastTyping.current > 3000) {
      lastTyping.current = now;
      dusky.typing();
    }
  };

  const rows = useMemo(() => {
    const out: ReactNode[] = [];
    let prevDay = "";
    msgs.forEach((m, i) => {
      const day = new Date(m.ts).toDateString();
      if (day !== prevDay) {
        out.push(
          <ChatDatePill key={`d-${day}`} className="my-2 font-normal">
            {dayLabel(m.ts)}
          </ChatDatePill>,
        );
        prevDay = day;
      }
      const prev = msgs[i - 1];
      const next = msgs[i + 1];
      const grouped = !!prev && prev.user === m.user && m.ts - prev.ts < 5 * 60_000 && new Date(prev.ts).toDateString() === day;
      const lastInGroup = !next || next.user !== m.user || next.ts - m.ts >= 5 * 60_000;
      const own = m.user === profile.username;
      const mentioned = !own && [...m.text.matchAll(MENTION_RE)].some((x) => x[1].toLowerCase() === profile.username.toLowerCase());
      const foot =
        m.status === "sending" ? "sending…" : m.status === "queued" ? "offline · will send when back" : lastInGroup ? timeFmt.format(m.ts) : null;
      out.push(
        <ChatMessage
          key={m.id}
          side={own ? "outgoing" : "incoming"}
          grouped={grouped}
          className={grouped ? "mt-0.5" : "mt-3"}
          author={<span style={{ color: userColor(m.user) }}>{m.user}</span>}
          avatar={<Avatar name={m.user} />}
          animateEntrance={fresh.has(m.id)}
          bubbleProps={{
            className: cn(
              "px-3 py-1.5 whitespace-pre-wrap break-words",
              own && "bg-dc-accent/20",
              mentioned && "ring-1 ring-dc-accent/60",
              m.status && "opacity-60",
            ),
          }}
          footer={foot ? <span className={cn(m.status === "queued" && "text-dc-accent")}>{foot}</span> : undefined}
        >
          <p>
            <RichText text={m.text} me={profile.username} />
          </p>
        </ChatMessage>,
      );
    });
    return out;
  }, [msgs, profile.username, fresh]);

  const dot = status === "online" ? "#a6e3a1" : status === "connecting" ? "#f9e2af" : "#f38ba8";
  const statusText = status === "online" ? `${online.length} online` : status === "connecting" ? "connecting…" : "no key";

  return (
    <Shell>
      <Panel
        title={
          <>
            Dusky Chat
            {unread > 0 && <span className="ml-1.5 rounded-full bg-dc-accent px-1.5 text-[11px] text-background">{unread}</span>}
          </>
        }
        className="flex flex-1 flex-col pb-1"
        right={
          <span title={online.join(", ")} className="flex items-center gap-1.5">
            {profile.muted && <span title="muted (/unmute)">🔕</span>}
            <span className="inline-block size-1.5 rounded-full" style={{ background: dot }} />
            {statusText}
          </span>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {loaded && msgs.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <Terrain theme="dark" play className="size-64 text-dc-accent" />
            </div>
          ) : (
            <ChatConversation
              scroll={scroll}
              label="Messages"
              jumpLabel="↓ latest"
              contentClassName="px-3 pb-2"
              className="[&_[data-slot=chat-message-bubble]]:rounded-lg"
            >
              {!loaded && status !== "unconfigured" && <p className="py-6 text-center text-muted-foreground">loading…</p>}
              {status === "unconfigured" && (
                <p className="py-6 text-center text-destructive">No Upstash key. Run ./install.sh &lt;url&gt; &lt;token&gt;</p>
              )}
              {rows}
              <ChatTypingIndicator
                className="mt-2"
                visible={typers.length > 0}
                label={typers.length === 1 ? `${typers[0]} is typing…` : `${typers.length} people are typing…`}
              />
            </ChatConversation>
          )}
        </div>
      </Panel>
      <PromptLine
        inputRef={inputRef}
        multiline
        label={<span style={{ color: userColor(profile.username) }}>{profile.username}: </span>}
        value={draft}
        onChange={onDraft}
        onSubmit={submit}
      />
      {(note || update) && (
        <p className="truncate text-[11px] text-dc-accent select-none">
          {note ?? "update available · git pull && ./install.sh"}
        </p>
      )}
    </Shell>
  );
}

/* ------------------------------------------------------------------ app */

export default function App() {
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    dusky.init().then(() => {
      setProfile(dusky.profile);
      setConfigured(dusky.status !== "unconfigured");
      setReady(true);
      setTimeout(() => dusky.ready(), 16); // show once painted (rAF doesn't run while hidden)
    });
  }, []);

  if (!ready) return null;
  if (!profile) return <Onboarding configured={configured} onDone={() => setProfile(dusky.profile)} />;
  return <Chat profile={profile} setProfile={(p) => setProfile({ ...p })} />;
}
