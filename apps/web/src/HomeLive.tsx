/**
 * The Home screen's live half (design boards DesktopRedesignHome and PersonalHome): what waits for you, today's
 * schedule, what runs now, the tools' blocks and, on wide screens, how the computer is doing; the user chooses and
 * orders them (edit mode). Its own chunk; nothing here needs a model.
 */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { InboxEta, InboxTaskView } from "@kesher/shared";
import { api, isRemote } from "./api";
import { startPolling } from "./poll";
import { toast, useLibrary } from "./library";
import { ACTIVE, eta, useDownloads } from "./Downloads";
import { L } from "./pages/InboxBell";
import type { PcStatus } from "./ComputerHub";
import { useParts } from "./parts";
import { HomeNeeds, useNeeds } from "./HomeNeeds";
import { TOOL_BLOCKS } from "./HomeToolBlocks";
import { loadLayout, moved, PRESETS, saveLayout, sorted, started, type HomeLayout } from "./home-layout";
import { Card, SectionHeading } from "./ui/Look";
import { HomeToday, useToday } from "./HomeToday";

interface Live {
  pc?: PcStatus;
  name?: string;
  activity: Record<string, { status: string; since: number }>;
  selfWork?: { status?: string; startedAt?: number; until?: number; items?: unknown[] } | undefined;
  tasks: InboxTaskView[];
  eta?: InboxEta["tasks"] | undefined;
}

function useHomeLive(): [Live, () => void] {
  const [live, setLive] = useState<Live>({ activity: {}, tasks: [] });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    // Each answer is shown as it comes: a slow one does not hold the others back.
    const read = <T,>(path: string, put: (r: T | undefined) => Partial<Live>) =>
      api<T>(path).catch(() => undefined).then((r) => void (alive && setLive((v) => ({ ...v, ...put(r) }))));
    void read<{ name?: string }>("/api/remote/links", (r) => (r?.name ? { name: r.name } : {}));
    const stop = startPolling(() => Promise.all([
      read<PcStatus>("/api/pc-status", (pc) => ({ pc: pc?.cards ? pc : undefined })),
      read<Live["activity"]>("/api/conversations/activity?since=1", (activity) => ({ activity: activity ?? {} })),
      read<{ run?: Live["selfWork"] }>("/api/self-work", (r) => ({ selfWork: r?.run ?? undefined })),
      read<{ tasks?: InboxTaskView[]; eta?: InboxEta }>("/api/task-inbox?fields=summary", (r) => ({ tasks: r?.tasks?.filter((x) => x.status === "running") ?? [], eta: r?.eta?.tasks })),
    ]).then(() => undefined), 5000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, [n]);
  return [live, () => setN((x) => x + 1)];
}

const gib = (b: number) => (b / 1024 ** 3).toFixed(1);

const left = (ms: number) => L(`נשארו ${eta(ms / 1000)}`, `${eta(ms / 1000)} left`);

/** How much of the way from `start` to `end` has passed, 0 to 100. */
const passed = (start: number, end: number, now: number) => Math.round(Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)));

/** A running task's note and bar: from the queue's estimate; without one, only that it runs. */
export function taskProgress(startedAt: number | undefined, etaAt: number | undefined, now: number): { note: string; pct?: number } {
  if (!etaAt || etaAt <= now) return { note: L("משימה", "task") };
  return { note: left(etaAt - now), ...(startedAt && startedAt < etaAt ? { pct: passed(startedAt, etaAt, now) } : {}) };
}

/** Self-work's note and bar: the items done, and the time it was given (the bar is that time passing). */
export function selfWorkProgress(run: NonNullable<Live["selfWork"]>, now: number): { note: string; pct?: number } {
  const done = run.items?.length ?? 0;
  const words = [done ? L(`${done} הושלמו`, `${done} done`) : L("עובד", "working")];
  if (!run.startedAt || !run.until || run.until <= now) return { note: words[0]! };
  return { note: `${words[0]} · ${L(`עוד עד ${eta((run.until - now) / 1000)}`, `up to ${eta((run.until - now) / 1000)} more`)}`, pct: passed(run.startedAt, run.until, now) };
}

function Meter({ label, value, pct }: { label: string; value: string; pct: number }) {
  return (
    <>
      <div className="hm-row"><span className="hm-grow hm-muted">{label}</span><b dir="ltr">{value}</b></div>
      <progress className="home-bar" max={100} value={Math.min(100, Math.max(0, pct))} aria-label={label} />
    </>
  );
}

/** One thing that runs now: its name, a note, a way to stop it, and its progress when it is known. */
function Running({ name, note, href, pct, onStop }: { name: string; note: string; href?: string; pct?: number; onStop?: () => Promise<unknown> }) {
  return (
    <Card className="hm-accent">
      <div className="hm-row">
        {href ? <a className="hm-grow hm-title" href={href} dir="auto">{name}</a> : <span className="hm-grow hm-title" dir="auto">{name}</span>}
        <span className="pill">{note}</span>
        {onStop && <button type="button" onClick={() => void onStop().catch((e: Error) => toast(e.message))}>{L("עצור", "Stop")}</button>}
      </div>
      {pct !== undefined && <progress className="home-bar" max={100} value={pct} aria-label={name} />}
    </Card>
  );
}

/** One block of the screen: `column` when wide; `count` is what it holds now (empty ones sink until a layout is saved). */
interface Block {
  id: string;
  title: [string, string];
  column: "main" | "side";
  count: number;
  node: ReactNode;
}

/** A block in edit mode: its name, up, down and hide, over the block itself. */
function Editing({ block, first, last, onMove, onHide }: { block: Block; first: boolean; last: boolean; onMove: (by: -1 | 1) => void; onHide: () => void }) {
  const name = L(...block.title);
  return (
    <div className="hm-edit">
      <div className="hm-row">
        <b className="hm-grow">{name}</b>
        <button type="button" aria-label={`${L("למעלה", "Move up")}: ${name}`} disabled={first} onClick={() => onMove(-1)}>↑</button>
        <button type="button" aria-label={`${L("למטה", "Move down")}: ${name}`} disabled={last} onClick={() => onMove(1)}>↓</button>
        <button type="button" onClick={onHide} aria-label={`${L("הסתר", "Hide")}: ${name}`}>{L("הסתר", "Hide")}</button>
      </div>
      <div className="hm-edit-body" inert>{block.node}</div>
    </div>
  );
}

/** A new user's first screen: pick what it is for, or leave it empty. Shown until answered. */
function EmptyStart({ calendar, onPick, onSkip }: { calendar: boolean; onPick: (layout: HomeLayout) => void; onSkip: () => void }) {
  const [picked, setPicked] = useState<string>();
  const preset = PRESETS.find((p) => p.id === picked);
  return (
    <Card className="hm-start">
      <b className="hm-title">{L("למה המסך הזה ישמש אותך?", "What do you need here?")}</b>
      <p className="hm-muted">{L("אפשר לשנות בכל רגע. שום דבר לא זז בלי שאמרת.", "You can change this any time. Nothing moves without your yes.")}</p>
      <div className="hm-chips">
        {PRESETS.map((p) => <button key={p.id} type="button" className="hm-chip" aria-pressed={picked === p.id} onClick={() => setPicked(p.id)}>{L(...p.title)}</button>)}
      </div>
      <div className="hm-row">
        <button type="button" className="primary" disabled={!preset} onClick={() => preset && onPick(preset.layout)}>{L("בנה לי מסך", "Build my screen")}</button>
        <button type="button" onClick={onSkip}>{L("דלג, להתחיל ריק", "Skip, start empty")}</button>
        {!calendar && <a className="hm-muted" href="#/settings">{L("חיבור יומן", "Connect a calendar")}</a>}
      </div>
    </Card>
  );
}

/**
 * The personal blocks under the Home's message box (what waits for you, today's schedule, what runs, the tools'
 * blocks), in the user's saved order, else by what has something in it. Wide: two columns, with the computer's state; narrow: one column without it.
 *
 * @param props - `pill`, the header's place for the connection pill, `children`, shown under the computer's card, and
 *   `narrow` (the phone).
 */
export function HomeLive({ pill, children, narrow }: { pill?: HTMLElement | null; children?: ReactNode; narrow?: boolean }) {
  const [live, refresh] = useHomeLive();
  const { needs, withClaude, refresh: refreshNeeds } = useNeeds();
  const { on } = useParts();
  const [layout, setLayout] = useState(loadLayout);
  // Edit mode's copy: nothing is saved until Done. `order: []` stays "by need".
  const [draft, setDraft] = useState<HomeLayout | null>(null);
  const [asked, setAsked] = useState(started);
  const schedule = useToday();
  const { conversations } = useLibrary();
  const downloads = useDownloads().filter((j) => ACTIVE.has(j.status));
  const post = (path: string) => api(path, { method: "POST", body: {} }).then(refresh);
  const chats = Object.keys(live.activity).filter((id) => live.activity[id]!.status === "running");
  const selfWork = live.selfWork?.status === "running" ? live.selfWork : undefined;
  const now = Date.now();
  const running = chats.length + downloads.length + live.tasks.length + (selfWork ? 1 : 0);
  const card = live.pc?.cards[0];
  const run: Block = { id: "running", title: ["רץ עכשיו", "Running now"], column: "main", count: running, node: (
    <Fragment key="running">
      <SectionHeading>{L("רץ עכשיו", "Running now")}{running ? ` · ${running}` : ""}</SectionHeading>
      {!running && <Card><p className="hm-muted">{L("שום דבר לא רץ.", "Nothing is running.")}</p></Card>}
      {selfWork && <Running name={L("עבודה עצמית", "Self-work")} href="#/self-work" {...selfWorkProgress(selfWork, now)} onStop={() => post("/api/self-work/stop")} />}
      {chats.map((id) => (
        <Running key={id} name={conversations.find((c) => c.id === id)?.title ?? L("שיחה", "Chat")} href={`#/c/${id}`} note={`${L("עונה", "answering")} · ${eta((now - live.activity[id]!.since) / 1000)}`} onStop={() => post(`/api/conversations/${id}/stop`)} />
      ))}
      {live.tasks.map((x) => (
        // A Gemini run cannot be stopped from here (the same as on the task's own page).
        <Running key={x.id} name={x.title} href={`#/task-inbox/${x.id}`} {...taskProgress(x.startedAt, live.eta?.[x.id]?.etaAt, now)} {...(x.runBy === "gemini" ? {} : { onStop: () => post(`/api/task-inbox/tasks/${x.id}/stop`) })} />
      ))}
      {downloads.map((j) => (
        // Stopping a download pauses it: it goes on from the same place (Downloads page).
        <Running key={j.id} name={j.label} href="#/downloads" note={j.etaSeconds ? left(j.etaSeconds * 1000) : L("מוריד", "downloading")} {...(j.total ? { pct: Math.round((j.received / j.total) * 100) } : {})} onStop={() => post(`/api/downloads/${j.id}/pause`)} />
      ))}
    </Fragment>
  ) };
  const computerNode = (
    <Fragment key="computer">
      <SectionHeading>{L("מצב המחשב", "Computer state")}</SectionHeading>
      <Card tone={live.pc ? "good" : "idle"}>
        <div className="hm-row">
          <b className="hm-grow hm-title"><bdi dir="ltr">{live.name ?? location.hostname}</bdi></b>
          <a className="pill" href="#/health">{L("בריאות המחשב", "PC health")}</a>
        </div>
        {card && <Meter label={L("כרטיס מסך", "Graphics card")} value={`${Math.round(card.util)}% · ${Math.round(card.temp)}°`} pct={card.util} />}
        {card && <Meter label={L("זיכרון וידאו", "Video memory")} value={`${gib(card.memUsed)} / ${gib(card.memTotal)} GB`} pct={(card.memUsed / card.memTotal) * 100} />}
        {live.pc && <p className="hm-muted">{live.pc.model ? <><bdi>{live.pc.model}</bdi> · {L("טעון", "loaded")}</> : L("אין מודל טעון", "No model loaded")}</p>}
      </Card>
    </Fragment>
  );
  const blocks: Block[] = [
    { id: "needs", title: ["מחכה לך", "Waiting for you"], column: "main", count: needs.length, node: <HomeNeeds key="needs" needs={needs} withClaude={withClaude} refresh={() => { refreshNeeds(); refresh(); }} /> },
    { id: "today", title: ["היום", "Today"], column: narrow ? "main" : "side", count: schedule?.today.length ?? 0, node: <HomeToday key="today" schedule={schedule} /> },
    run,
    ...TOOL_BLOCKS.filter((t) => !t.part || on(t.part)).map((t): Block => ({ id: t.id, title: t.title, column: t.column, count: 1, node: <t.Block key={t.id} /> })),
    // The phone has no computer card.
    ...(narrow ? [] : [{ id: "computer", title: ["מצב המחשב", "Computer state"] as [string, string], column: "side" as const, count: 1, node: computerNode }]),
  ];
  const current = draft ?? layout;
  const all = sorted(blocks, current?.order.length ? current : null);
  const hidden = current?.hidden ?? [];
  const shown = all.filter((b) => !hidden.includes(b.id));
  // Wide: two columns, so a block moves among its column's blocks; narrow: one.
  const peers = (b: Block) => shown.filter((x) => narrow || x.column === b.column).map((x) => x.id);
  const show = (b: Block) => {
    if (!draft) return b.node;
    const p = peers(b);
    return (
      <Editing key={b.id} block={b} first={p[0] === b.id} last={p.at(-1) === b.id}
        onMove={(by) => setDraft({ ...draft, order: moved(all.map((x) => x.id), p, b.id, by) })}
        onHide={() => setDraft({ ...draft, hidden: [...draft.hidden, b.id] })} />
    );
  };
  const save = (next: HomeLayout | null) => {
    saveLayout(next);
    setLayout(next);
    setDraft(null);
    setAsked(true);
  };
  const fresh = !asked && !layout && !!schedule && !schedule.today.length && !needs.length && !running && !conversations.length;
  const bar = (
    <div className="hm-bar">
      {draft ? (
        <>
          <span className="hm-muted hm-grow">{L("מסדרים ומסתירים בלוקים. שום דבר לא נשמר עד סיום.", "Order and hide blocks. Nothing is saved until Done.")}</span>
          <button type="button" onClick={() => setDraft({ order: [], hidden: [] })}>{L("איפוס", "Reset")}</button>
          <button type="button" onClick={() => setDraft(null)}>{L("ביטול", "Cancel")}</button>
          <button type="button" className="primary" onClick={() => save(draft.order.length || draft.hidden.length ? draft : null)}>{L("סיום", "Done")}</button>
          {hidden.map((id) => {
            const b = all.find((x) => x.id === id);
            return b && <button key={id} type="button" className="hm-chip" onClick={() => setDraft({ ...draft, hidden: hidden.filter((x) => x !== id) })}>{L("להציג", "Show")}: {L(...b.title)}</button>;
          })}
        </>
      ) : (
        <button type="button" className="hm-chip hm-edit-open" onClick={() => setDraft(layout ?? { order: [], hidden: [] })}>{L("עריכת מסך", "Edit screen")}</button>
      )}
    </div>
  );
  const start = fresh && !draft && <EmptyStart calendar={schedule.calendar} onPick={save} onSkip={() => { saveLayout(null); setAsked(true); }} />;
  if (narrow) return <div className="home-cols home-narrow">{bar}<section>{start}{shown.map(show)}</section></div>;
  return (
    <div className="home-cols">
      {pill && live.pc && createPortal(<span className="pill good">● {L("מחובר", "Connected")}{isRemote() ? "" : ` · ${L("המחשב הזה", "this computer")}`}</span>, pill)}
      {bar}
      <section>{start}{shown.filter((b) => b.column === "main").map(show)}</section>
      <section>
        {shown.filter((b) => b.column === "side").map(show)}
        {children}
      </section>
    </div>
  );
}
