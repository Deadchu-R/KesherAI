/**
 * The wide Home screen's live half (design board DesktopRedesignHome): what waits for you, what runs now and how the
 * computer is doing. Its own chunk, loaded on wide screens only; nothing here needs a model.
 */
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { InboxTaskView, WaitItem } from "@kesher/shared";
import { api, isRemote } from "./api";
import { startPolling } from "./poll";
import { getLocale } from "./i18n";
import { toast, useLibrary } from "./library";
import { ACTIVE, eta, useDownloads } from "./Downloads";
import { answerApproval, L, type InboxApproval } from "./pages/InboxBell";
import type { PcStatus } from "./ComputerHub";
import { waitedWords, waitKindWords } from "./who-waits-view";
import { Card, LinkRow, SectionHeading } from "./ui/Look";

interface Live {
  pc?: PcStatus;
  name?: string;
  approvals: InboxApproval[];
  questions: WaitItem[];
  activity: Record<string, string>;
  selfWork?: string;
  tasks: InboxTaskView[];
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
      read<Record<string, string>>("/api/conversations/activity", (activity) => ({ activity: activity ?? {} })),
      read<{ run?: { status?: string } }>("/api/self-work", (r) => ({ selfWork: r?.run?.status })),
      read<{ tasks?: InboxTaskView[] }>("/api/task-inbox?fields=summary", (r) => ({ tasks: r?.tasks?.filter((x) => x.status === "running") ?? [] })),
    ]).then(() => undefined), 5000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, [n]);
  return [live, () => setN((x) => x + 1)];
}

const gib = (b: number) => (b / 1024 ** 3).toFixed(1);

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
    <Card>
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
 * The two columns under the wide Home's message box.
 *
 * @param props - `pill`, the header's place for the connection pill, and `children`, shown under the computer's card.
 */
export function HomeLive({ pill, children }: { pill: HTMLElement | null; children?: ReactNode }) {
  const [live, refresh] = useHomeLive();
  const { conversations } = useLibrary();
  const downloads = useDownloads().filter((j) => ACTIVE.has(j.status));
  const he = getLocale() === "he";
  const post = (path: string) => api(path, { method: "POST", body: {} }).then(refresh);
  const chats = Object.keys(live.activity).filter((id) => live.activity[id] === "running");
  const selfWork = live.selfWork === "running";
  const running = chats.length + downloads.length + live.tasks.length + (selfWork ? 1 : 0);
  const waiting = live.approvals.length + live.questions.length;
  const card = live.pc?.cards[0];
  const answer = (a: InboxApproval, decision: "allow" | "deny") => void answerApproval(a, decision).then(refresh);
  return (
    <div className="home-cols">
      {pill && live.pc && createPortal(<span className="pill good">● {L("מחובר", "Connected")}{isRemote() ? "" : ` · ${L("המחשב הזה", "this computer")}`}</span>, pill)}
      <section>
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
          <LinkRow key={`${q.link}-${q.since}`} name={<bdi>{waitKindWords(q.what, he)}: {q.title}</bdi>} note={waitedWords(q.since, Date.now(), he)} onClick={() => { location.hash = q.link; }} />
        ))}
        <SectionHeading>{L("רץ עכשיו", "Running now")}{running ? ` · ${running}` : ""}</SectionHeading>
        {!running && <Card><p className="hm-muted">{L("שום דבר לא רץ.", "Nothing is running.")}</p></Card>}
        {selfWork && <Running name={L("עבודה עצמית", "Self-work")} href="#/self-work" note={L("עובד", "working")} onStop={() => post("/api/self-work/stop")} />}
        {chats.map((id) => (
          <Running key={id} name={conversations.find((c) => c.id === id)?.title ?? L("שיחה", "Chat")} href={`#/c/${id}`} note={L("עונה", "answering")} onStop={() => post(`/api/conversations/${id}/stop`)} />
        ))}
        {live.tasks.map((x) => (
          // A Gemini run cannot be stopped from here (the same as on the task's own page).
          <Running key={x.id} name={x.title} href={`#/task-inbox/${x.id}`} note={L("משימה", "task")} {...(x.runBy === "gemini" ? {} : { onStop: () => post(`/api/task-inbox/tasks/${x.id}/stop`) })} />
        ))}
        {downloads.map((j) => (
          // Stopping a download pauses it: it goes on from the same place (Downloads page).
          <Running key={j.id} name={j.label} href="#/downloads" note={j.etaSeconds ? L(`נשארו ${eta(j.etaSeconds)}`, `${eta(j.etaSeconds)} left`) : L("מוריד", "downloading")} {...(j.total ? { pct: Math.round((j.received / j.total) * 100) } : {})} onStop={() => post(`/api/downloads/${j.id}/pause`)} />
        ))}
      </section>
      <section>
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
        {children}
      </section>
    </div>
  );
}
