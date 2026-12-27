/**
 * "עיצובים מ-Gemini" (#/research/designs, in the research library; also in the chat as the research app page): the screen
 * designs Gemini sent with `kesher_submit_design` (docs/GEMINI_MCP.md, "Designs"). Each card shows the design's picture
 * (desktop 1280 / phone 390, rendered on the PC with JavaScript off and the network blocked), its notes, and Accept /
 * Reject / Needs changes with a note; Accept can also add an inbox task "build this screen"; an accepted design can be
 * marked published ("סמן כפורסם") once its boards are in the design doc. Before the pictures exist
 * (or on a PC without Playwright) the sanitized page shows in a fully sandboxed frame that loads and runs nothing.
 * Every action is this page's own API call (routes/design-proposals.ts).
 *
 * Also the Research tab's "Design prompt" card ({@link DesignPromptCard}): a prompt with KesherAI's design rules to paste
 * into Gemini.
 */
import { useEffect, useState } from "react";
import { WindowedRows } from "../ShowMoreRows";
import { designKeyCounts, dupCards, PROPOSAL_STATE_WORDS, publishedLine, type DesignFolderRecord, type DesignProposalState, type DesignPublished } from "@kesher/shared";
import { api, ApiError, withToken } from "../api";
import "./design-dups.css";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { FolderLine, PublishFolderButton, PublishFolderPanel } from "./DesignPublishFolder";
import { keepIfSame, startPolling } from "../poll";
import { CardHead } from "../ui/Rows";
import { LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

type State = DesignProposalState;
/** One design proposal (design-proposals.ts `DesignProposal`). */
export interface Proposal {
  id: string;
  group: string;
  title: string;
  screen: string;
  kind: "new" | "change";
  notes: string;
  variant?: string;
  receivedAt: string;
  state: State;
  note?: string;
  render: "waiting" | "done" | "failed" | "no-browser";
  renderError?: string;
  task?: string;
  /** The design task it answers (design-queue.ts): a task id or `rev-<proposal>`. */
  taskId?: string;
  /** When and where it went into the design doc (state "published"). */
  published?: DesignPublished;
  /** When and where it was written to the publish folder (state "folder"; DesignPublishFolder.tsx). */
  folder?: DesignFolderRecord;
  /** The approved proposal of the same screen and task this newer one would replace. */
  updateOf?: string;
  /** State "superseded": the newer proposal that took its place, and the state it had. */
  supersededBy?: string;
  was?: State;
  /** Kept with "keep both". */
  keep?: boolean;
}

/**
 * Sends a decision. Accepting a design whose screen and task already have an approved one needs the owner's choice
 * (never a silent double approval): without `approved` the PC answers "approved-exists" and this returns "choose".
 *
 * @param id - The proposal.
 * @param body - The state, note, task flag and, after the choice, `approved: "replace" | "keep"`.
 * @returns "done", or "choose" when the replace / keep-both choice is needed.
 */
export async function decideProposal(id: string, body: { state: State; note?: string; task?: boolean; approved?: "replace" | "keep" }): Promise<"done" | "choose"> {
  try {
    await api(`/api/design-proposals/${encodeURIComponent(id)}/decide`, { method: "POST", body });
    return "done";
  } catch (e) {
    if (e instanceof ApiError && e.code === "approved-exists") return "choose";
    throw e;
  }
}

/** The one-tap choice when an approved design of the same screen exists: replace it (default, focused) or keep both. */
export function ApprovedChoiceBox({ busy, onPick, onCancel }: { busy: boolean; onPick: (c: "replace" | "keep") => void; onCancel: () => void }) {
  return (
    <div className="stack ddup-choice" role="group" aria-label={L("כבר יש עיצוב מאושר", "An approved design exists")}>
      <CardHead icon="swap" level={3} title={L("כבר יש עיצוב מאושר", "An approved design exists")} state={L("בחרו", "Choose")} tone="warn" />
      <span className="small" dir="auto">{L("כבר יש עיצוב מאושר למסך ולמשימה האלה. מה לעשות?", "This screen and task already have an approved design. What now?")}</span>
      <div className="row wrap">
        <Button variant="primary" type="button" autoFocus disabled={busy} onClick={() => onPick("replace")}>{L("החלף את המאושר", "Replace the approved one")}</Button>
        <Button type="button" disabled={busy} onClick={() => onPick("keep")}>⧉ {L("השאר את שניהם", "Keep both")}</Button>
        <Button type="button" className="ghost" disabled={busy} onClick={onCancel}>{L("ביטול", "Cancel")}</Button>
      </div>
    </div>
  );
}

/** A small phone-width picture of a proposal (or a placeholder before it is rendered). */
function MiniShot({ p }: { p: Proposal }) {
  return p.render === "done"
    ? <img className="dtab-thumb" src={withToken(`/api/design-proposals/${encodeURIComponent(p.id)}/shot/phone`)} alt="" loading="lazy" />
    : <span className="dtab-thumb dtab-nothumb small muted" aria-hidden>🎨</span>;
}

/** "Update of an approved design": the approved design's picture next to the new one's, so the two can be compared. */
export function UpdateOfBox({ p, all }: { p: Proposal; all: readonly Proposal[] }) {
  const old = p.updateOf ? all.find((x) => x.id === p.updateOf) : undefined;
  if (!old) return null;
  return (
    <div className="stack ddup-update">
      <CardHead icon="compare" level={3} title={L("עדכון לעיצוב מאושר", "Update of an approved design")} state={L("הישן מול החדש", "old vs new")} />
      <div className="row ddup-pair">
        <figure className="stack ddup-fig"><MiniShot p={old} /><figcaption className="small muted">{L("מאושר כעת", "Approved now")}</figcaption></figure>
        <figure className="stack ddup-fig"><MiniShot p={p} /><figcaption className="small muted">{L("חדש", "New")}</figcaption></figure>
      </div>
    </div>
  );
}

/** The "×3" chip: how many times the same design (screen and task) arrived. */
export function ArrivalsChip({ n }: { n: number }) {
  if (n < 2) return null;
  return <span className="tinbox-chip ddup-count" title={L(`הגיע ${n} פעמים`, `Arrived ${n} times`)} aria-label={L(`הגיע ${n} פעמים`, `Arrived ${n} times`)}>×{n}</span>;
}

/** The older arrivals of a design, folded: picture, state and date of each (never deleted). */
export function OlderVersions({ older }: { older: readonly Proposal[] }) {
  if (!older.length) return null;
  const he = getLocale() === "he";
  return (
    <details className="ddup-older">
      <summary className="small">{L(`גרסאות קודמות (${older.length})`, `Older versions (${older.length})`)}</summary>
      <div className="stack">
        {older.map((o) => (
          <div key={o.id} className="row ddup-old">
            <MiniShot p={o} />
            <div className="stack grow ddup-old-main">
              <span className="small" dir="auto">{o.variant ? `${o.variant} · ` : ""}{new Date(o.receivedAt).toLocaleString(he ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" })}</span>
              <span className="small muted" dir="auto">{o.was ? L(`היה: ${PROPOSAL_STATE_WORDS[o.was]?.[0] ?? o.was}`, `Was: ${PROPOSAL_STATE_WORDS[o.was]?.[1] ?? o.was}`) : L(PROPOSAL_STATE_WORDS[o.state]?.[0] ?? o.state, PROPOSAL_STATE_WORDS[o.state]?.[1] ?? o.state)}</span>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

/**
 * Marks an accepted proposal published (its boards are in the design doc), through the API; a repeat changes nothing.
 *
 * @param id - The proposal.
 */
export async function markProposalPublished(id: string): Promise<void> {
  await api(`/api/design-proposals/${encodeURIComponent(id)}/published`, { method: "POST", body: {} });
  toast(L("סומן כפורסם", "Marked as published"));
}

/**
 * "סמן הכול כפורסם / Mark all published": one tap marks every accepted design published (its own API call, so it works
 * on the phone through remote and inside the chat the same way).
 *
 * @param props.count - How many accepted designs wait (the button is off at 0).
 * @param props.reload - Reloads the proposals afterwards.
 */
export function MarkAllPublishedButton({ count, reload }: { count: number; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = () => {
    setBusy(true);
    void api<{ marked: string[] }>("/api/design-proposals/published/all", { method: "POST", body: {} })
      .then((r) => { toast(L(`סומנו כפורסמו: ${r.marked.length}`, `Marked published: ${r.marked.length}`)); reload(); }, (e) => toast((e as Error).message))
      .finally(() => setBusy(false));
  };
  return <Button type="button" disabled={busy || !count} onClick={go}>📤 {L(`סמן הכול כפורסם (${count})`, `Mark all published (${count})`)}</Button>;
}

/** The state chip of a proposal card. */
export function ProposalStateChip({ state }: { state: State }) {
  const [he, en, tone] = PROPOSAL_STATE_WORDS[state] ?? [state, state, ""];
  return <span className={`tinbox-chip gdesign-state ${tone}`}>{L(he, en)}</span>;
}

/** The "published · time · doc · version" line of a published proposal (nothing for others). */
export function PublishedLine({ p }: { p: Proposal }) {
  if (p.state !== "published" || !p.published) return null;
  const he = getLocale() === "he";
  const when = (iso: string) => new Date(iso).toLocaleString(he ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" });
  return <span className="small muted gdesign-publine" dir="auto">📤 {publishedLine(p.published, he, when)}</span>;
}

/**
 * The filter of the list: designs waiting for a decision first, the decided ones on their own.
 *
 * @param items - All proposals.
 * @param show - "open" (new and needs changes) or "decided" (accepted, published, rejected and closed).
 */
export function filterProposals(items: readonly Proposal[], show: "open" | "decided"): Proposal[] {
  return items.filter((p) => p.state !== "superseded" && (show === "open" ? p.state === "new" || p.state === "changes" : p.state !== "new" && p.state !== "changes"));
}

const phoneNow = () => typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;

/** The live preview: the sanitized page in a frame with no permissions (no scripts, no same origin) and a CSP that loads nothing. */
export function SandboxPreview({ id, width, scale, height = "60vh" }: { id: string; width: number; scale?: number; height?: string }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => void api<{ html: string }>(`/api/design-proposals/${encodeURIComponent(id)}/page`).then((r) => setHtml(r.html), () => setHtml("")), [id]);
  if (html === null) return <p className="muted small">{L("טוען…", "Loading…")}</p>;
  if (!html) return <p className="muted small">{L("הדף לא נמצא.", "Page not found.")}</p>;
  if (scale !== undefined) {
    // Fixed-width page scaled to fit: the box has the scaled size, the frame keeps its real width and scrolls inside.
    return (
      <div className="gdesign-scaled" dir="ltr" style={{ width: Math.round(width * scale), height }}>
        <iframe className="gdesign-frame" title={L("תצוגה מקדימה", "Preview")} sandbox="" referrerPolicy="no-referrer" srcDoc={html}
          style={{ width, height: `calc(${height} / ${scale})`, transform: `scale(${scale})`, transformOrigin: "top left" }} />
      </div>
    );
  }
  return <iframe className="gdesign-frame" title={L("תצוגה מקדימה", "Preview")} sandbox="" referrerPolicy="no-referrer" srcDoc={html} style={{ width: `min(100%, ${width}px)` }} />;
}

/** One design card. */
function DesignCard({ p, reload, all = [], older = [], arrivals = 1 }: { p: Proposal; reload: () => void; all?: readonly Proposal[]; older?: readonly Proposal[]; arrivals?: number }) {
  const [vp, setVp] = useState<"desktop" | "phone">(phoneNow() ? "phone" : "desktop");
  const [note, setNote] = useState(p.note ?? "");
  const [task, setTask] = useState(true);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const decide = async (state: State, approved?: "replace" | "keep") => {
    if (state === "changes" && !note.trim()) {
      setAsking(true);
      return;
    }
    setBusy(true);
    try {
      if ((await decideProposal(p.id, { state, note, task: state === "accepted" && task, ...(approved ? { approved } : {}) })) === "choose") {
        setChoosing(true);
        return;
      }
      setChoosing(false);
      toast(state === "accepted" ? L("אושר: נוסף למועמדים למסמך העיצוב", "Accepted: added to the design-doc candidates") : L("נשמר", "Saved"));
      setAsking(false);
      reload();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const again = () => void api(`/api/design-proposals/${encodeURIComponent(p.id)}/render`, { method: "POST", body: {} }).then(() => { toast(L("מצייר שוב…", "Rendering again…")); setTimeout(reload, 8000); }, (e) => toast((e as Error).message));
  const publish = () => {
    setBusy(true);
    void markProposalPublished(p.id).then(reload, (e) => toast((e as Error).message)).finally(() => setBusy(false));
  };
  return (
    <div className={`card stack gdesign-card gdesign-${p.state}`}>
      <div className="row wrap">
        <b className="grow" dir="auto">{p.title}</b>
        <ArrivalsChip n={arrivals} />
        <ProposalStateChip state={p.state} />
      </div>
      <UpdateOfBox p={p} all={all} />
      <PublishedLine p={p} />
      <FolderLine p={p} />
      <span className="small muted">
        {p.screen} · {p.kind === "change" ? L("שינוי למסך קיים", "Change to a screen") : L("מסך חדש", "New screen")}
        {p.variant ? ` · ${L("וריאנט", "Variant")} ${p.variant}` : ""} · {new Date(p.receivedAt).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB")}
      </span>
      <div className="row wrap gdesign-vp" role="tablist" aria-label={L("רוחב", "Width")}>
        <button type="button" role="tab" aria-selected={vp === "desktop"} className={vp === "desktop" ? "on" : ""} onClick={() => setVp("desktop")}>🖥 {L("מחשב 1280", "Desktop 1280")}</button>
        <button type="button" role="tab" aria-selected={vp === "phone"} className={vp === "phone" ? "on" : ""} onClick={() => setVp("phone")}>📱 {L("טלפון 390", "Phone 390")}</button>
      </div>
      <div className="gdesign-shot">
        {p.render === "done" ? (
          <a href={withToken(`/api/design-proposals/${encodeURIComponent(p.id)}/shot/${vp}`)} target="_blank" rel="noreferrer">
            <img src={withToken(`/api/design-proposals/${encodeURIComponent(p.id)}/shot/${vp}`)} alt={p.title} loading="lazy" className={`gdesign-img gdesign-img-${vp}`} />
          </a>
        ) : (
          <div className="stack">
            <span className="small muted">
              {p.render === "waiting" ? L("מצייר תמונות במחשב…", "Rendering pictures on the PC…")
                : p.render === "no-browser" ? L("אין דפדפן ציור במחשב הזה: תצוגה חיה מבודדת (בלי סקריפטים ובלי רשת).", "No render browser on this PC: an isolated live preview (no scripts, no network).")
                : `${L("הציור נכשל", "Render failed")}: ${p.renderError ?? ""}`}
            </span>
            <SandboxPreview id={p.id} width={vp === "phone" ? 390 : 1280} />
          </div>
        )}
      </div>
      {p.notes && <p className="small gdesign-notes" dir="auto">{p.notes}</p>}
      {p.note && <p className="small research-hint">✎ {p.note}</p>}
      {p.task && <a className="small" href={`#/task-inbox/${encodeURIComponent(p.task)}`}>🧩 {L("משימת בנייה:", "Build task:")} {p.task}</a>}
      {(asking || p.state === "changes") && (
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={L("מה לשנות?", "What should change?")} aria-label={L("הערה", "Note")} />
      )}
      <div className="row wrap">
        {p.state !== "accepted" && p.state !== "published" && p.state !== "folder" && (
          <label className="row small">
            <input type="checkbox" checked={task} onChange={(e) => setTask(e.target.checked)} />
            <span>{L("גם משימה \"לבנות את המסך\"", "Also a \"build this screen\" task")}</span>
          </label>
        )}
      </div>
      <div className="row wrap">
        {p.state !== "accepted" && p.state !== "published" && p.state !== "folder" && <Button variant="primary" type="button" disabled={busy} onClick={() => void decide("accepted")}>✓ {L("אשר", "Accept")}</Button>}
        <PublishFolderButton p={p} reload={reload} />
        {(p.state === "accepted" || p.state === "folder") && <Button type="button" disabled={busy} onClick={publish}>📤 {L("סמן כפורסם", "Mark as published")}</Button>}
        <Button type="button" disabled={busy} onClick={() => void decide("changes")}>✎ {L("צריך שינויים", "Needs changes")}</Button>
        {p.state !== "rejected" && <Button type="button" disabled={busy} onClick={() => void decide("rejected")}>✕ {L("דחה", "Reject")}</Button>}
        {(p.render === "failed" || p.render === "no-browser") && <Button type="button" onClick={again}>🔄 {L("צייר שוב", "Render again")}</Button>}
      </div>
      {choosing && <ApprovedChoiceBox busy={busy} onPick={(c) => void decide("accepted", c)} onCancel={() => setChoosing(false)} />}
      <OlderVersions older={older} />
    </div>
  );
}

/**
 * The design list as it came (`GET /api/design-proposals?fields=summary`), made safe once: a proposal sent by an older
 * PC, the relay or a model may miss its title, screen or notes, and a card must never throw on it (2026-12-07).
 *
 * @param raw - The answer's `items` (any JSON).
 * @returns The proposals with an id, their texts filled (empty when missing).
 */
export function safeProposals(raw: unknown): Proposal[] {
  if (!Array.isArray(raw)) return [];
  const s = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
  return raw.filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null && typeof (p as { id?: unknown }).id === "string").map((p) => {
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null));
    for (const k of ["group", "title", "screen", "notes", "receivedAt"]) out[k] = s(p[k]);
    out.state = s(p.state, "waiting");
    out.render = s(p.render, "waiting");
    out.kind = p.kind === "change" ? "change" : "new";
    return out as unknown as Proposal;
  });
}

/** The designs view of the research library. */
export function GeminiDesigns() {
  const [data, setData] = useState<{ items: Proposal[]; candidates: string; rev?: string } | null>(null);
  const [show, setShow] = useState<"open" | "decided">("open");
  const load = () => void api<{ items: Proposal[]; candidates: string; rev?: string }>("/api/design-proposals?fields=summary").then((r) => setData((old) => keepIfSame(old, { ...r, items: safeProposals(r?.items), candidates: typeof r?.candidates === "string" ? r.candidates : "" })), () => setData({ items: [], candidates: "" }));
  useEffect(() => {
    load();
    const t = startPolling(load, 20_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  // One card per design (screen and task): its newest pages, with the older arrivals folded on the first one.
  const cards = data ? dupCards(data.items) : [];
  const rows = cards.flatMap((c) => filterProposals([...c.current, ...c.standing], show).map((p, i) => ({ p, older: i ? [] : c.older, arrivals: i ? 1 : c.arrivals })));
  const items = rows.map((r) => r.p);
  const counts = designKeyCounts(data?.items ?? []);
  const open = counts.waiting;
  return (
    <div className="stack gdesigns">
      <a href="#/research">← {L("כל המחקרים", "All research")}</a>
      <h2>🎨 {L("עיצובים מ-Gemini", "Designs from Gemini")}</h2>
      <p className="small muted">{L("עיצובי מסכים ש-Gemini שלח דרך המחבר (kesher_submit_design). מאושרים עוברים למועמדים למסמך העיצוב.", "Screen designs Gemini sent through the connector (kesher_submit_design). Accepted ones become design-doc candidates.")}</p>
      <div className="row wrap">
        <button type="button" className={show === "open" ? "on" : ""} onClick={() => setShow("open")}>{L("ממתינים", "Waiting")} ({open})</button>
        <button type="button" className={show === "decided" ? "on" : ""} onClick={() => setShow("decided")}>{L("הוחלט", "Decided")} ({new Set(cards.filter((c) => filterProposals([...c.current, ...c.standing], "decided").length).map((c) => c.key)).size})</button>
        <a className="button" href="#/task-inbox?research">✨ {L("בקשת עיצוב", "Design prompt")}</a>
      </div>
      {!data && <LoadingRows what={L("את העיצובים", "the designs")} />}
      {data && !items.length && <p className="muted">{show === "open" ? L("אין עיצובים שממתינים. צרו בקשת עיצוב והדביקו ב-Gemini.", "No designs waiting. Make a design prompt and paste it into Gemini.") : L("עוד לא הוחלט על אף עיצוב.", "No decided designs yet.")}</p>}
      {show === "decided" && <div className="row wrap"><MarkAllPublishedButton count={counts.publish} reload={load} /></div>}
      {show === "decided" && <PublishFolderPanel approved={counts.publish} reload={load} />}
      <WindowedRows items={rows} step={20} resetKey={show} render={(r) => <DesignCard key={r.p.id} p={r.p} reload={load} all={data?.items ?? []} older={r.older} arrivals={r.arrivals} />} />
      {!!data?.candidates && show === "decided" && <p className="small muted" dir="auto">{L("תיקיית המועמדים:", "Candidates folder:")} <code dir="ltr">design-proposals/candidates</code></p>}
    </div>
  );
}

/** Research › Design prompt: a prompt for Gemini with KesherAI's design rules, two variants and kesher_submit_design. */
export function DesignPromptCard() {
  const [screen, setScreen] = useState("");
  const [kind, setKind] = useState<"new" | "change">("new");
  const [goal, setGoal] = useState("");
  const [current, setCurrent] = useState("");
  const [prompt, setPrompt] = useState("");
  const make = async () => {
    try {
      const r = await api<{ prompt: string }>("/api/design-proposals/prompt", { method: "POST", body: { screen, kind, goal, current } });
      setPrompt(r.prompt);
      void clipboardWrite(r.prompt).then(() => toast(L("הבקשה הועתקה", "Prompt copied")), () => undefined);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <details className="card stack design-prompt">
      <summary>🎨 {L("בקשת עיצוב ל-Gemini", "Design prompt for Gemini")}</summary>
      <p className="small muted">{L("בקשה עם כללי העיצוב של KesherAI (צבעים, פינות, RTL, טלפון 390), שני וריאנטים, ובסוף שליחה ל-KesherAI עם kesher_submit_design.", "A prompt with KesherAI's design rules (colours, radii, RTL, 390 px phone), two variants, ending with sending to KesherAI via kesher_submit_design.")}</p>
      <input value={screen} onChange={(e) => setScreen(e.target.value)} placeholder={L("איזה מסך או פיצ'ר?", "Which screen or feature?")} aria-label={L("מסך", "Screen")} maxLength={120} />
      <div className="row wrap" role="radiogroup" aria-label={L("סוג", "Kind")}>
        <label className="row small"><input type="radio" checked={kind === "new"} onChange={() => setKind("new")} /> <span>{L("מסך חדש", "New screen")}</span></label>
        <label className="row small"><input type="radio" checked={kind === "change"} onChange={() => setKind("change")} /> <span>{L("שינוי למסך קיים", "Change a screen")}</span></label>
      </div>
      <textarea rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={L("מה הוא צריך לעשות? (רשות)", "What must it do? (optional)")} aria-label={L("מטרה", "Goal")} />
      {kind === "change" && <textarea rows={3} value={current} onChange={(e) => setCurrent(e.target.value)} placeholder={L("תיאור המסך כמו שהוא עכשיו, מלמעלה למטה (רשות)", "The screen as it is now, top to bottom (optional)")} aria-label={L("המסך עכשיו", "Current screen")} />}
      <div className="row wrap">
        <Button variant="primary" type="button" disabled={!screen.trim()} onClick={() => void make()}>📋 {L("צור והעתק", "Make and copy")}</Button>
        <a className="button" href="#/research/designs">🖼 {L("עיצובים שהתקבלו", "Received designs")}</a>
      </div>
      {prompt && <pre className="research-text" dir="ltr">{prompt}</pre>}
    </details>
  );
}
