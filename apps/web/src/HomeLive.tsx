/**
 * The Home screen's live half (design boards DesktopRedesignHome and PersonalHome): what waits for you, today's
 * schedule, what runs now and, on wide screens, how the computer is doing. Its own chunk; nothing here needs a model.
 */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { InboxEta, InboxTaskView, WaitItem } from "@kesher/shared";
import { api, isRemote } from "./api";
import { startPolling } from "./poll";
import { getLocale } from "./i18n";
import { toast, useLibrary } from "./library";
import { ACTIVE, eta, useDownloads } from "./Downloads";
import { answerApproval, L, type InboxApproval } from "./pages/InboxBell";
import type { PcStatus } from "./ComputerHub";
import { waitedWords, waitKindWords } from "./who-waits-view";
import { Card, SectionHeading } from "./ui/Look";
import { byNeed } from "./home-today";
import { HomeToday, useToday } from "./HomeToday";

interface Live {
  pc?: PcStatus;
  name?: string;
  approvals: InboxApproval[];
  questions: WaitItem[];
  activity: Record<string, { status: string; since: number }>;
  selfWork?: { status?: string; startedAt?: number; until?: number; items?: unknown[] } | undefined;
  tasks: InboxTaskView[];
  eta?: InboxEta["tasks"] | undefined;
}

function useHomeLive(): [Live, () => void] {
  const [live, setLive] = useState<Live>({ approvals: [], questions: [], activity: {}, tasks: [] });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    // Each answer is shown as it comes: a slow one does not hold the others back.
    const read = <T,>(path: string, put: (r: T | undefined) => Partial<Live>) =>
      api<T>(path).catch(() => undefined).then((r) => void (alive && setLive((v) => ({ ...v, ...put(r) }))));
    void read<{ name?: string }>("/api/remote/links", (r) => (r?.name ? { name: r.name } : {}));
    const stop = startPolling(() => Promise.all([
      read<PcStatus>("/api/pc-status", (pc) => ({ pc: pc?.cards ? pc : undefined })),
      read<InboxApproval[]>("/api/approvals", (a) => ({ approvals: Array.isArray(a) ? a : [] })),
      // Approvals have their own cards, with Allow and Deny.
      read<WaitItem[]>("/api/inbox/waits", (w) => ({ questions: Array.isArray(w) ? w.filter((x) => x.who === "roee" && x.what !== "approval") : [] })),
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

/**
 * The personal blocks under the Home's message box (what waits for you, today's schedule, what runs), ordered by what
 * has something in it. Wide: two columns, with the computer's state; narrow: one column without it.
 *
 * @param props - `pill`, the header's place for the connection pill, `children`, shown under the computer's card, and
 *   `narrow` (the phone).
 */
export function HomeLive({ pill, children, narrow }: { pill?: HTMLElement | null; children?: ReactNode; narrow?: boolean }) {
  const [live, refresh] = useHomeLive();
  const schedule = useToday();
  const { conversations } = useLibrary();
  const downloads = useDownloads().filter((j) => ACTIVE.has(j.status));
  const he = getLocale() === "he";
  const post = (path: string) => api(path, { method: "POST", body: {} }).then(refresh);
  const chats = Object.keys(live.activity).filter((id) => live.activity[id]!.status === "running");
  const selfWork = live.selfWork?.status === "running" ? live.selfWork : undefined;
  const now = Date.now();
  const running = chats.length + downloads.length + live.tasks.length + (selfWork ? 1 : 0);
  const waiting = live.approvals.length + live.questions.length;
  const card = live.pc?.cards[0];
  const answer = (a: InboxApproval, decision: "allow" | "deny") => void answerApproval(a, decision).then(refresh);
  const reply = (ask: NonNullable<WaitItem["ask"]>, text: string) =>
    void api(`/api/conversations/${ask.conversationId}/answers/${ask.questionId}`, { method: "POST", body: { text } }).then(refresh, (e: Error) => toast(e.message));
  const needs = { id: "needs", count: waiting, node: (
    <Fragment key="needs">
      <SectionHeading>{L("מחכה לך", "Waiting for you")}{waiting ? ` · ${waiting}` : ""}</SectionHeading>
      {!waiting && <Card><p className="hm-muted">{L("אין כרגע מה לאשר או לענות.", "Nothing to approve or answer right now.")}</p></Card>}
      {live.approvals.map((a) => (
        <Card key={a.requestId} tone="warn">
          <b className="hm-title" dir="auto">{L("אישור", "Approve")}: {a.purpose || a.reason || a.tool}</b>
          <a className="hm-muted" href={a.kind === "chat" ? `#/c/${a.conversationId}` : "#/self-work"} dir="auto">{a.title || L("שיחה", "Chat")} · {waitedWords(Date.parse(a.at) || 0, Date.now(), he)}</a>
          {a.preview && <pre className="hm-pre" dir="ltr" tabIndex={0}>{a.preview}</pre>}
          <div className="hm-row">
            <button type="button" className="primary" onClick={() => answer(a, "allow")}>{L("אשר", "Allow")}</button>
            <button type="button" onClick={() => answer(a, "deny")}>{L("דחה", "Deny")}</button>
          </div>
        </Card>
      ))}
      {live.questions.map((q) => (
        <Card key={q.ask?.questionId ?? `${q.link}-${q.since}`} className="hm-accent">
          <b className="hm-title" dir="auto">{waitKindWords(q.what, he)}: {q.ask?.question ?? q.title}</b>
          <a className="hm-muted" href={q.link}>{q.ask && <><bdi>{q.title || L("שיחה", "Chat")}</bdi> · </>}{waitedWords(q.since, now, he)}</a>
          <div className="hm-row">
            {q.ask?.options?.map((o) => <button key={o} type="button" dir="auto" onClick={() => reply(q.ask!, o)}>{o}</button>)}
            <a className="hm-open" href={q.link}>{q.what === "question" ? L("ענה", "Answer") : L("פתח", "Open")}</a>
          </div>
        </Card>
      ))}
    </Fragment>
  ) };
  const run = { id: "running", count: running, node: (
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
  const today = { id: "today", count: schedule?.today.length ?? 0, node: <HomeToday key="today" schedule={schedule} /> };
  const computer = (
    <>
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
    </>
  );
  if (narrow) return <div className="home-cols home-narrow"><section>{byNeed([needs, today, run]).map((b) => b.node)}</section></div>;
  return (
    <div className="home-cols">
      {pill && live.pc && createPortal(<span className="pill good">● {L("מחובר", "Connected")}{isRemote() ? "" : ` · ${L("המחשב הזה", "this computer")}`}</span>, pill)}
      <section>{byNeed([needs, run]).map((b) => b.node)}</section>
      <section>
        {today.node}
        {computer}
        {children}
      </section>
    </div>
  );
}
