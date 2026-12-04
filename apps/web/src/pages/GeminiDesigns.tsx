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
import { PROPOSAL_STATE_WORDS, publishedLine, type DesignFolderRecord, type DesignProposalState, type DesignPublished } from "@kesher/shared";
import { api, withToken } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { FolderLine, PublishFolderButton, PublishFolderPanel } from "./DesignPublishFolder";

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
  return items.filter((p) => (show === "open" ? p.state === "new" || p.state === "changes" : p.state !== "new" && p.state !== "changes"));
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
function DesignCard({ p, reload }: { p: Proposal; reload: () => void }) {
  const [vp, setVp] = useState<"desktop" | "phone">(phoneNow() ? "phone" : "desktop");
  const [note, setNote] = useState(p.note ?? "");
  const [task, setTask] = useState(true);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const decide = async (state: State) => {
    if (state === "changes" && !note.trim()) {
      setAsking(true);
      return;
    }
    setBusy(true);
    try {
      await api(`/api/design-proposals/${encodeURIComponent(p.id)}/decide`, { method: "POST", body: { state, note, task: state === "accepted" && task } });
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
        <ProposalStateChip state={p.state} />
      </div>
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
        {p.state !== "accepted" && p.state !== "published" && p.state !== "folder" && <button type="button" className="primary" disabled={busy} onClick={() => void decide("accepted")}>✓ {L("אשר", "Accept")}</button>}
        <PublishFolderButton p={p} reload={reload} />
        {(p.state === "accepted" || p.state === "folder") && <button type="button" disabled={busy} onClick={publish}>📤 {L("סמן כפורסם", "Mark as published")}</button>}
        <button type="button" disabled={busy} onClick={() => void decide("changes")}>✎ {L("צריך שינויים", "Needs changes")}</button>
        {p.state !== "rejected" && <button type="button" disabled={busy} onClick={() => void decide("rejected")}>✕ {L("דחה", "Reject")}</button>}
        {(p.render === "failed" || p.render === "no-browser") && <button type="button" onClick={again}>🔄 {L("צייר שוב", "Render again")}</button>}
      </div>
    </div>
  );
}

/** The designs view of the research library. */
export function GeminiDesigns() {
  const [data, setData] = useState<{ items: Proposal[]; candidates: string } | null>(null);
  const [show, setShow] = useState<"open" | "decided">("open");
  const load = () => void api<{ items: Proposal[]; candidates: string }>("/api/design-proposals").then(setData, () => setData({ items: [], candidates: "" }));
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);
  const items = data ? filterProposals(data.items, show) : [];
  const open = data ? filterProposals(data.items, "open").length : 0;
  return (
    <div className="stack gdesigns">
      <a href="#/research">← {L("כל המחקרים", "All research")}</a>
      <h2>🎨 {L("עיצובים מ-Gemini", "Designs from Gemini")}</h2>
      <p className="small muted">{L("עיצובי מסכים ש-Gemini שלח דרך המחבר (kesher_submit_design). מאושרים עוברים למועמדים למסמך העיצוב.", "Screen designs Gemini sent through the connector (kesher_submit_design). Accepted ones become design-doc candidates.")}</p>
      <div className="row wrap">
        <button type="button" className={show === "open" ? "on" : ""} onClick={() => setShow("open")}>{L("ממתינים", "Waiting")} ({open})</button>
        <button type="button" className={show === "decided" ? "on" : ""} onClick={() => setShow("decided")}>{L("הוחלט", "Decided")} ({(data?.items.length ?? 0) - open})</button>
        <a className="button" href="#/task-inbox?research">✨ {L("בקשת עיצוב", "Design prompt")}</a>
      </div>
      {!data && <p className="muted">{L("טוען…", "Loading…")}</p>}
      {data && !items.length && <p className="muted">{show === "open" ? L("אין עיצובים שממתינים. צרו בקשת עיצוב והדביקו ב-Gemini.", "No designs waiting. Make a design prompt and paste it into Gemini.") : L("עוד לא הוחלט על אף עיצוב.", "No decided designs yet.")}</p>}
      {show === "decided" && <PublishFolderPanel approved={data?.items.filter((p) => p.state === "accepted").length ?? 0} reload={load} />}
      {items.map((p) => <DesignCard key={p.id} p={p} reload={load} />)}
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
        <button type="button" className="primary" disabled={!screen.trim()} onClick={() => void make()}>📋 {L("צור והעתק", "Make and copy")}</button>
        <a className="button" href="#/research/designs">🖼 {L("עיצובים שהתקבלו", "Received designs")}</a>
      </div>
      {prompt && <pre className="research-text" dir="ltr">{prompt}</pre>}
    </details>
  );
}
