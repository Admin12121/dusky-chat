import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MessagesSquareIcon } from "lucide-react";
import { ChatConversation } from "@/components/chat/chat-conversation";
import { ChatMessage } from "@/components/chat/chat-message";
import { ChatDatePill } from "@/components/chat/chat-date-pill";
import { ChatTypingIndicator } from "@/components/chat/chat-typing-indicator";
import { ChatEmptyState } from "@/components/chat/chat-states";
import { useChatScroll } from "@/components/chat/hooks/use-chat-scroll";
import { cn } from "@/lib/utils";
import {
  applyTheme,
  dusky,
  userColor,
  type ChatMsg,
  type InitState,
  type Profile,
  type Status,
} from "@/lib/dusky";

/* ------------------------------------------------------------------ shell */

/** The Dusky Polkit look: a rounded box with the title cut into the top border. */
function Panel({
  title,
  right,
  children,
  className,
}: {
  title: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <fieldset
      className={cn(
        "relative min-h-0 min-w-0 rounded-md border border-dc-accent px-0 pt-0",
        className,
      )}
    >
      <legend className="mx-auto px-2 text-dc-accent select-none">{title}</legend>
      {right && (
        <div className="absolute -top-[0.7rem] right-3 bg-background px-1.5 text-[11px] text-muted-foreground select-none">
          {right}
        </div>
      )}
      {children}
    </fieldset>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex h-full flex-col gap-2 p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") dusky.hide();
      }}
    >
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
  disabled,
  placeholder,
  multiline,
  inputRef,
}: {
  label: ReactNode;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  placeholder?: string;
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
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !(multiline && e.shiftKey)) {
            e.preventDefault();
            onSubmit();
          }
        }}
        className="min-w-0 flex-1 resize-none bg-transparent leading-5 caret-foreground outline-none placeholder:text-muted-foreground/60 disabled:opacity-50"
        style={{ caretShape: "bar" } as React.CSSProperties}
      />
    </label>
  );
}

/* ------------------------------------------------------------------ onboarding */

function Onboarding({ onDone, configured }: { onDone: (p: Profile) => void; configured: boolean }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const r = await dusky.setProfile(name);
    if (r.ok && r.profile) onDone(r.profile);
    else setErr(r.error ?? "invalid name");
  };
  return (
    <Shell>
      <Panel title="Dusky Chat" className="px-4 pb-3">
        <p className="leading-5">A username is required to join the chat.</p>
        <p className="mt-4 leading-5 text-muted-foreground">
          No account, no password. Pick a name your friends will see.
        </p>
        {!configured && (
          <p className="mt-3 leading-5 text-destructive">
            No Upstash key bundled. Add one to .env and rebuild.
          </p>
        )}
      </Panel>
      <PromptLine label="User: " value={name} onChange={(v) => (setErr(null), setName(v))} onSubmit={submit} />
      {err && <p className="text-destructive">{err}</p>}
    </Shell>
  );
}

/* ------------------------------------------------------------------ chat */

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

function dayLabel(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  const yest = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return dayFmt.format(d);
}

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

function StatusDot({ status }: { status: Status }) {
  const color =
    status === "online" ? "#a6e3a1" : status === "connecting" ? "#f9e2af" : "#f38ba8";
  return <span className="inline-block size-1.5 rounded-full align-middle" style={{ background: color }} />;
}

function Chat({ init, profile, setProfile }: { init: InitState; profile: Profile; setProfile: (p: Profile) => void }) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<{ status: Status; detail: string | null }>({
    status: init.status,
    detail: null,
  });
  const [online, setOnline] = useState<string[]>([]);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);

  const scroll = useChatScroll({ itemCount: msgs.length });

  const addMsg = useCallback((m: ChatMsg) => {
    setMsgs((prev) => {
      if (prev.some((p) => p.id === m.id && !p.pending)) return prev;
      const without = prev.filter((p) => p.id !== m.id);
      return [...without, m].sort((a, b) => a.ts - b.ts).slice(-400);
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
        setMsgs(h.filter((m) => m.ts >= Date.now() - init.ttlMs));
        setLoaded(true);
        scroll.resetScroll(true);
      }),
      dusky.on("message", (m) => {
        setFresh((f) => new Set(f).add(m.id));
        addMsg(m);
      }),
      dusky.on("online", setOnline),
      dusky.on("join", ({ user }) => setOnline((o) => (o.includes(user) ? o : [...o, user]))),
      dusky.on("leave", ({ user }) => setOnline((o) => o.filter((u) => u !== user))),
      dusky.on("typing", ({ user }) => setTyping((t) => ({ ...t, [user]: Date.now() + 4000 }))),
      dusky.on("shown", (v) => v && setTimeout(() => inputRef.current?.focus(), 30)),
      dusky.on("focus", (v) => v && inputRef.current?.focus()),
    ];
    dusky.sync();
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addMsg]);

  // chats live for ttlMs (30 min): drop expired ones from view
  useEffect(() => {
    const prune = () => {
      const cutoff = Date.now() - init.ttlMs;
      setMsgs((cur) => (cur.some((m) => m.ts < cutoff) ? cur.filter((m) => m.ts >= cutoff) : cur));
    };
    prune();
    const t = setInterval(prune, 15_000);
    return () => clearInterval(t);
  }, [init.ttlMs, msgs.length]);

  // expire typing indicators
  useEffect(() => {
    const keys = Object.keys(typing);
    if (!keys.length) return;
    const t = setTimeout(() => {
      const now = Date.now();
      setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, exp]) => exp > now)));
    }, 1000);
    return () => clearTimeout(t);
  }, [typing]);

  const typers = Object.keys(typing);

  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    // slash commands
    if (text.startsWith("/nick ")) {
      const r = await dusky.setProfile(text.slice(6));
      if (r.ok && r.profile) {
        setProfile(r.profile);
        setNote(`you are now ${r.profile.username}`);
      } else setNote(r.error ?? "invalid name");
      setDraft("");
      return;
    }
    if (text === "/clear") {
      setMsgs([]);
      setDraft("");
      return;
    }
    if (text === "/help") {
      setNote(`/nick <name> · /clear · msgs vanish after ${Math.round(init.ttlMs / 60_000)} min · esc hide`);
      setDraft("");
      return;
    }
    const pendingId = `pending-${Date.now()}`;
    setDraft("");
    addMsg({ type: "msg", id: pendingId, user: profile.username, text, ts: Date.now(), pending: true });
    scroll.scrollToLatest();
    const r = await dusky.send(text);
    setMsgs((prev) => {
      const rest = prev.filter((p) => p.id !== pendingId);
      return r.ok && r.msg && !rest.some((p) => p.id === r.msg!.id) ? [...rest, r.msg] : rest;
    });
    if (!r.ok) {
      setDraft(text);
      setNote(`not sent: ${r.error ?? "offline"}`);
    }
  };

  const onDraft = (v: string) => {
    setDraft(v);
    setNote(null);
    const now = Date.now();
    if (v && now - lastTyping.current > 3000) {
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
      out.push(
        <ChatMessage
          key={m.id}
          side={own ? "outgoing" : "incoming"}
          grouped={grouped}
          className={grouped ? "mt-0.5" : "mt-3"}
          author={<span style={{ color: userColor(m.user) }}>{m.user}</span>}
          avatar={<Avatar name={m.user} />}
          animateEntrance={fresh.has(m.id) || m.pending}
          bubbleProps={{
            className: cn(
              "px-3 py-1.5 whitespace-pre-wrap break-words",
              own && "bg-dc-accent/20",
              m.pending && "opacity-60",
            ),
          }}
          footer={lastInGroup ? <span>{m.pending ? "sending…" : timeFmt.format(m.ts)}</span> : undefined}
        >
          {m.text}
        </ChatMessage>,
      );
    });
    return out;
  }, [msgs, profile.username, fresh]);

  const statusText =
    status.status === "online"
      ? `${online.length || 1} online`
      : status.status === "connecting"
        ? "connecting…"
        : status.status === "unconfigured"
          ? "no key"
          : "offline";

  return (
    <Shell>
      <Panel
        title="Dusky Chat"
        className="flex flex-1 flex-col pb-1"
        right={
          <span title={online.join(", ") || status.detail || ""} className="flex items-center gap-1.5">
            <StatusDot status={status.status} /> {statusText}
          </span>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {loaded && msgs.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <ChatEmptyState
                icon={<MessagesSquareIcon />}
                title={`#${init.room}`}
                description={`Quiet in here. Say hi 👋 Messages vanish after ${Math.round(init.ttlMs / 60_000)} min.`}
              />
            </div>
          ) : (
            <ChatConversation
              scroll={scroll}
              label="Messages"
              jumpLabel="↓ latest"
              contentClassName="px-3 pb-2"
              className="[&_[data-slot=chat-message-bubble]]:rounded-lg"
            >
              {!loaded && status.status !== "unconfigured" && (
                <p className="py-6 text-center text-muted-foreground">loading history…</p>
              )}
              {status.status === "unconfigured" && (
                <p className="py-6 text-center text-destructive">
                  No Upstash key configured. Add it to .env and rebuild.
                </p>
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
        placeholder={status.status === "online" ? "" : "offline"}
      />
      {note && <p className="truncate text-[11px] text-dc-accent select-none">{note}</p>}
    </Shell>
  );
}

/* ------------------------------------------------------------------ app */

export default function App() {
  const [init, setInit] = useState<InitState | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    dusky.init().then((s) => {
      applyTheme(s.theme);
      setInit(s);
      setProfile(s.profile);
    });
    return dusky.on("theme", applyTheme);
  }, []);

  if (!init) return null;
  if (!profile) return <Onboarding configured={init.configured} onDone={setProfile} />;
  return <Chat init={init} profile={profile} setProfile={setProfile} />;
}
