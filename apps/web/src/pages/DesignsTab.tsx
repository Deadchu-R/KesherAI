/**
 * Tasks › Designs ("🎨 עיצובים", the task inbox's fourth tab): design work done by other models (PC agents, Gemini, any
 * provider); Claude only reviews and publishes. Three lists: the design tasks (kind "design") with who is doing each,
 * the proposals that arrived with a thumbnail, the target screen and "אשר לפרסום" / "החזר עם הערה" / "סגור", the
 * approved ones waiting for the nightly 21:00 / ~10:00 design-doc update (with "סמן כפורסם"), and "פורסמו": the ones
 * already in the design doc, with when and which doc version. Plus the public index of every screen.
 * Every button is a direct API call (routes/design-proposals.ts), never a chat message; the same page is in the chat.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WindowedRows } from "../ShowMoreRows";
import { DESIGN_INDEX_URL, defaultProposalViewport, designBucket, dupCards, EXECUTOR_NAMES, type DesignBucket, manualDesignPrompt, nextProposalState, PROPOSAL_VIEWPORT_WIDTH, proposalOpenLabel, proposalPreviewScale, PREVIEW_ZOOM, stepZoom, type ProposalViewport, type DesignProposalAction, type InboxTaskSummary } from "@kesher/shared";
import { api, withToken } from "../api";
import { getLocale } from "../i18n";
import { clipboardWrite } from "../clipboard";
import { toast } from "../library";
import { FolderLine, PublishAllBox, PublishFolderButton, PublishFolderPanel } from "./DesignPublishFolder";
import { ApprovedChoiceBox, ArrivalsChip, decideProposal, MarkAllPublishedButton, markProposalPublished, OlderVersions, ProposalStateChip, PublishedLine, safeProposals, SandboxPreview, UpdateOfBox, type Proposal } from "./GeminiDesigns";
import { startPolling } from "../poll";
import { mergeById, sameItems } from "../stable-rows";
import { EmptyState } from "../ui/StateViews";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The proposals, refreshed every 20 s; shared by the tab and its count chip (null until the first answer). */
export function useDesignProposals(): { items: Proposal[] | null; reload: () => void } {
  const [items, setItems] = useState<Proposal[] | null>(null);
  // Stable, and unchanged proposals keep their object (stable-rows.ts), so the memo rows skip a poll that changed nothing.
  const reload = useCallback(() => void api<{ items: Proposal[] }>("/api/design-proposals?fields=summary").then((r) => setItems((cur) => mergeById(cur ?? undefined, safeProposals(r?.items)) as Proposal[]), () => setItems((cur) => cur ?? [])), []);
  useEffect(() => {
    reload();
    const t = startPolling(reload, 20_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  return { items, reload };
}

/** The proposal's preview in a closable sheet (Escape or a tap outside closes it), with a phone/desktop switch and the design context. */
function ProposalSheet({ p, onClose }: { p: Proposal; onClose: () => void }) {
  const [vp, setVp] = useState<ProposalViewport>(() => defaultProposalViewport(window.innerWidth));
  const [notesOpen, setNotesOpen] = useState(() => window.innerWidth > 760);
  const [avail, setAvail] = useState(0);
  // Full window (Roee 04.12) and zoom (a multiple of the fit-to-width scale; 1 = fits).
  const [full, setFull] = useState(false);
  const [zoom, setZoom] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") return; // the Dialog's: leaves full screen first, then closes
      if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === "+" || e.key === "=") setZoom((z) => stepZoom(z, 1));
      else if (e.key === "-") setZoom((z) => stepZoom(z, -1));
      else if (e.key === "0") setZoom(1);
      else if (e.key === "f" || e.key === "F") setFull((f) => !f);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, full]);
  // Ctrl + wheel (and a trackpad pinch) zooms the design instead of the page.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => stepZoom(z, e.deltaY < 0 ? 1 : -1));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  // The width the preview may use; the desktop page is scaled down to it.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setAvail(el.clientWidth);
    read();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = PROPOSAL_VIEWPORT_WIDTH[vp];
  const scale = proposalPreviewScale(avail, width) * zoom;
  return (
    <Dialog open bare title={p.title} onClose={() => (full ? setFull(false) : onClose())} backdropClassName="fl-sheet-bg" className={`fl-sheet dtab-sheet${vp === "desktop" ? " dtab-sheet-wide" : ""}${full ? " dtab-full" : ""}`} boxProps={{ dir: "auto" }}>
      <div className="row">
        <h2 className="grow" dir="auto">{p.title}</h2>
        <Button type="button" className="ghost" aria-label={L("סגור", "Close")} onClick={onClose} autoFocus>✕</Button>
      </div>
      <div className="row wrap dtab-vp" role="group" aria-label={L("רוחב התצוגה", "Preview width")}>
        <Button type="button" aria-pressed={vp === "phone"} className={vp === "phone" ? "on" : ""} onClick={() => setVp("phone")}>📱 {L("טלפון", "Phone")}</Button>
        <Button type="button" aria-pressed={vp === "desktop"} className={vp === "desktop" ? "on" : ""} onClick={() => setVp("desktop")}>🖥️ {L("דסקטופ", "Desktop")}</Button>
      </div>
      <div className="row wrap dtab-zoom" role="group" aria-label={L("זום ומסך מלא", "Zoom and full screen")}>
        <Button type="button" aria-pressed={full} className={full ? "on" : ""} onClick={() => setFull((f) => !f)} title={L("מסך מלא (F). Esc חוזר", "Full screen (F). Esc goes back")}>⛶ {full ? L("יציאה ממסך מלא", "Exit full screen") : L("מסך מלא", "Full screen")}</Button>
        <Button type="button" aria-label={L("הקטנה", "Zoom out")} disabled={zoom <= PREVIEW_ZOOM.min} onClick={() => setZoom((z) => stepZoom(z, -1))}>−</Button>
        <span className="small dtab-zoom-pct" aria-live="polite">{Math.round(zoom * 100)}%</span>
        <Button type="button" aria-label={L("הגדלה", "Zoom in")} disabled={zoom >= PREVIEW_ZOOM.max} onClick={() => setZoom((z) => stepZoom(z, 1))}>+</Button>
        <Button type="button" disabled={zoom === 1} onClick={() => setZoom(1)} title="0">{L("התאמה", "Fit")}</Button>
      </div>
      <div ref={box} className="dtab-preview">
        <SandboxPreview id={p.id} width={width} scale={scale} height={full ? "calc(100dvh - 190px)" : "60vh"} />
      </div>
      <span className="small muted" dir="auto">{L("מסך", "Screen")}: {p.screen} · {p.kind === "change" ? L("שינוי", "Change") : L("חדש", "New")}</span>
      {p.notes && (
        <div className="stack">
          <Button type="button" className="dtab-notes-btn" aria-expanded={notesOpen} aria-controls="dtab-notes" onClick={() => setNotesOpen((o) => !o)}>
            📝 {L("הקשר: מה עוצב", "Context: what was designed")} {notesOpen ? "▴" : "▾"}
          </Button>
          {notesOpen && <p id="dtab-notes" className="small dtab-notes" dir="auto">{p.notes}</p>}
        </div>
      )}
    </Dialog>
  );
}

/** One proposal: a thumbnail (phone width), its screen, and the buttons its state allows. */
const NO_ROWS: readonly Proposal[] = [];

const ProposalRow = memo(function ProposalRow({ p, reload, all = NO_ROWS, older = NO_ROWS, arrivals = 1 }: { p: Proposal; reload: () => void; all?: readonly Proposal[]; older?: readonly Proposal[]; arrivals?: number }) {
  const [note, setNote] = useState(p.note ?? "");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Accepting while an approved design of the same screen exists: "replace" (default) or "keep both". */
  const [choosing, setChoosing] = useState(false);
  /** The proposal's preview in a sheet (works at 390 px, in remote and in the chat: it is a plain overlay). */
  const [view, setView] = useState(false);
  const bucket = designBucket(p.state);
  const approve = async (approved: "replace" | "keep") => {
    setBusy(true);
    try {
      await decideProposal(p.id, { state: "accepted", approved });
      toast(approved === "replace" ? L("אושר: מחליף את העיצוב הקודם", "Approved: replaces the earlier design") : L("אושר: שני העיצובים נשמרו", "Approved: both designs kept"));
      setChoosing(false);
      reload();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const go = async (action: DesignProposalAction) => {
    const next = nextProposalState(p.state, action, note);
    if ("error" in next) {
      if (action === "return") setAsking(true);
      else toast(next.error);
      return;
    }
    setBusy(true);
    try {
      if (action === "publish") {
        await markProposalPublished(p.id);
        reload();
        return;
      }
      if ((await decideProposal(p.id, { state: next.state, note: action === "return" ? note : "" })) === "choose") {
        setChoosing(true);
        return;
      }
      toast(action === "approve" ? L("אושר: ממתין לפרסום", "Approved: waiting to publish") : L("נשמר", "Saved"));
      setAsking(false);
      reload();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card variant="card" className={`stack gdesign-card gdesign-${p.state} dtab-row`}>
      <div className="row wrap">
        <Button type="button" className="dtab-thumb-btn" aria-label={proposalOpenLabel(p.title, getLocale() === "he")} onClick={() => setView(true)}>
          {p.render === "done" ? (
            <img className="dtab-thumb" src={withToken(`/api/design-proposals/${encodeURIComponent(p.id)}/shot/phone`)} alt="" loading="lazy" />
          ) : (
            <span className="dtab-thumb dtab-nothumb small muted" aria-hidden>🎨</span>
          )}
        </Button>
        <div className="stack grow dtab-main">
          <div className="row wrap dtab-head">
            <Button type="button" variant="link" className="dtab-title grow" onClick={() => setView(true)} dir="auto">{p.title}</Button>
            <ArrivalsChip n={arrivals} />
            <ProposalStateChip state={p.state} />
          </div>
          <span className="small muted" dir="auto">{L("מסך", "Screen")}: {p.screen} · {p.kind === "change" ? L("שינוי", "Change") : L("חדש", "New")}{p.variant ? ` · ${p.variant}` : ""}</span>
          {p.note && <span className="small research-hint" dir="auto">✎ {p.note}</span>}
          {p.taskId && <span className="small muted">{L("עונה למשימה", "Answers task")} <bdi dir="ltr">{p.taskId}</bdi></span>}
          <PublishedLine p={p} />
          <FolderLine p={p} />
        </div>
      </div>
      <UpdateOfBox p={p} all={all} />
      {view && <ProposalSheet p={p} onClose={() => setView(false)} />}
      {asking && <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={L("מה לשנות?", "What should change?")} aria-label={L("הערה", "Note")} />}
      <div className="row wrap">
        {bucket === "ended" ? (
          <Button type="button" disabled={busy} onClick={() => void go("reopen")}>↺ {L("פתח מחדש", "Reopen")}</Button>
        ) : bucket === "published" ? (
          <>
            <PublishFolderButton p={p} reload={reload} />
            <Button type="button" disabled={busy} onClick={() => void go("return")}>✎ {L("החזר עם הערה", "Return with a note")}</Button>
          </>
        ) : (
          <>
            {bucket === "waiting" && <Button variant="primary" type="button" disabled={busy} onClick={() => void go("approve")}>✓ {L("אשר לפרסום", "Approve for publishing")}</Button>}
            {bucket === "publish" && <PublishFolderButton p={p} reload={reload} />}
            {bucket === "publish" && <Button variant="primary" type="button" disabled={busy} onClick={() => void go("publish")}>📤 {L("סמן כפורסם", "Mark as published")}</Button>}
            <Button type="button" disabled={busy} onClick={() => void go("return")}>✎ {L("החזר עם הערה", "Return with a note")}</Button>
            <Button type="button" disabled={busy} onClick={() => void go("close")}>✕ {L("סגור", "Close")}</Button>
          </>
        )}
      </div>
      {choosing && <ApprovedChoiceBox busy={busy} onPick={(c) => void approve(c)} onCancel={() => setChoosing(false)} />}
      <OlderVersions older={older} />
    </Card>
  );
}, (a, b) => a.p === b.p && a.reload === b.reload && a.arrivals === b.arrivals && sameItems(a.older, b.older)
  // The row looks at `all` only for the design its proposal updates.
  && (!a.p.updateOf || a.all?.find((x) => x.id === a.p.updateOf) === b.all?.find((x) => x.id === b.p.updateOf)));

/** One row of a section: the proposal, its duplicate key, and (on the card's lead row) the folded older arrivals and their count. */
interface DupRow {
  p: Proposal;
  key: string;
  older: readonly Proposal[];
  arrivals: number;
}

/** How many published proposals the tab shows before "show all". */
const PUBLISHED_SHOWN = 5;

/** A design task's row: its title, who is doing it and where it stands. */
function TaskRow({ t }: { t: InboxTaskSummary }) {
  return (
    <Card as="a" variant="card" className="row wrap dtab-task" href={`#/task-inbox/${encodeURIComponent(t.id)}`}>
      <span className="grow" dir="auto">{t.label?.name || t.title}</span>
      <span className="tinbox-chip">{EXECUTOR_NAMES[t.runBy] ?? t.runBy}</span>
      <span className="small muted">{t.status}</span>
    </Card>
  );
}

/**
 * The prompt to paste into a Gemini chat that has the KesherAI connector on ("take a design task from KesherAI and design
 * it"), with a Copy button: one task, or up to ten at once. The agent takes the next task with `kesher_next_design`, gets
 * the full prompt (the screen, why, KesherAI's style and principles, the sizes, the current board) and sends the design
 * back with `kesher_submit_design`; it then appears below as a proposal. A scheduled Gemini chat uses the research link
 * of its agent with `/design` added (no tools needed).
 */
function DesignPromptCard() {
  const [n, setN] = useState(1);
  const prompt = manualDesignPrompt("A", n);
  return (
    <Card variant="card" className="stack dtab-prompt">
      <b>{L("בקשו מ-Gemini לעצב", "Ask Gemini to design")}</b>
      <p className="small muted">{L("הדביקו בצ'אט של Gemini שהמחבר של KesherAI מחובר בו. הוא לוקח משימת עיצוב ומחזיר את העיצוב לכאן.", "Paste it into a Gemini chat that has the KesherAI connector on. It takes a design task and sends the design back here.")}</p>
      <textarea readOnly rows={5} value={prompt} dir="auto" aria-label={L("הנחיה ל-Gemini", "Prompt for Gemini")} onFocus={(e) => e.currentTarget.select()} />
      <div className="row wrap">
        <label className="small row">{L("משימות", "Tasks")}
          <Select className="ksel-field" value={n} onChange={(e) => setN(Number(e.target.value))} aria-label={L("כמה משימות", "How many tasks")}>
            {[1, 2, 3, 5, 8, 10].map((x) => <option key={x} value={x}>{x}</option>)}
          </Select>
        </label>
        <Button variant="primary" type="button" onClick={() => void clipboardWrite(prompt).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")))}>⧉ {L("העתק", "Copy")}</Button>
      </div>
      <p className="small muted">{L("הרצה מתוזמנת: הקישור של הסוכן במחקר › סוכנים, עם", "Scheduled run: the agent's link in Research › Agents, with")} <bdi dir="ltr">/design</bdi> {L("בסוף.", "added at the end.")}</p>
    </Card>
  );
}

/**
 * The tab.
 *
 * @param p - The inbox's tasks, the proposals and a reload for the proposals.
 */
export function DesignsTab({ tasks, proposals, reload }: { tasks: readonly InboxTaskSummary[]; proposals: readonly Proposal[]; reload: () => void }) {
  const mine = useMemo(() => tasks.filter((t) => t.kind === "design" && !["done", "declined", "skipped"].includes(t.status)), [tasks]);
  // One card per design (screen and task, shared `dupCards`): the newest arrival to decide on, the older ones folded.
  const cards = useMemo(() => dupCards(proposals), [proposals]);
  const section = (b: DesignBucket): DupRow[] => cards.flatMap((c) => [...c.current, ...c.standing].filter((p) => p.state !== "superseded" && designBucket(p.state) === b).map((p, i) => {
    const lead = i === 0 && c.current.includes(p);
    return { p, key: c.key, older: lead ? c.older : [], arrivals: lead ? c.arrivals : 1 };
  }));
  const keysOf = (rows: readonly DupRow[]) => new Set(rows.map((r) => r.key)).size;
  const waiting = section("waiting");
  const publish = section("publish");
  // Newest publish first; the list is long-lived, so it shows the latest few until "show all".
  const published = section("published").sort((a, b) => (b.p.published?.at ?? b.p.folder?.at ?? "").localeCompare(a.p.published?.at ?? a.p.folder?.at ?? ""));
  const [allPublished, setAllPublished] = useState(false);
  const shownPublished = allPublished ? published : published.slice(0, PUBLISHED_SHOWN);
  const row = (r: DupRow) => <ProposalRow key={r.p.id} p={r.p} reload={reload} all={proposals} older={r.older} arrivals={r.arrivals} />;
  return (
    <div className="stack dtab">
      <div className="row wrap">
        <p className="small muted grow">{L("העיצובים נעשים על ידי מודלים אחרים; Claude רק בודק ומפרסם.", "Designs are made by other models; Claude only reviews and publishes.")}</p>
        <a className="button" href="#/design">🎨 {L("קנבס אישורים", "Approvals canvas")}</a>
        <a className="button" href={DESIGN_INDEX_URL} target="_blank" rel="noreferrer">🌐 {L("פתח את כל המסכים", "Open all screens")}</a>
      </div>
      <DesignPromptCard />
      <h2>{L("משימות עיצוב", "Design tasks")} ({mine.length})</h2>
      {!mine.length && <EmptyState icon="box" text={L("אין משימות עיצוב פתוחות. ＋ משימה › עיצוב.", "No open design tasks. ＋ Task › Design.")} />}
      {/* Hundreds of design tasks and proposals with pictures drew at once; now a part at a time (list-window.ts). */}
      <WindowedRows items={mine} step={30} render={(t) => <TaskRow key={t.id} t={t} />} />
      <h2>{L("הצעות שהגיעו", "Proposals that arrived")} ({keysOf(waiting)})</h2>
      {!waiting.length && <EmptyState icon="box" text={L("אין הצעות שממתינות להחלטה.", "No proposals waiting for a decision.")} />}
      <WindowedRows items={waiting} step={20} render={row} />
      <h2>{L("ממתינים לפרסום", "Waiting to publish")} ({keysOf(publish)})</h2>
      <p className="small muted">{L("נכנסים לעדכון מסמך העיצוב של 21:00 ושל כ-10:00.", "They go into the 21:00 and ~10:00 design-doc updates.")}</p>
      <PublishAllBox approved={keysOf(publish)} reload={reload} />
      <div className="row wrap">
        <MarkAllPublishedButton count={keysOf(publish)} reload={reload} />
        <span className="small muted grow">{L("אחרי פרסום למסמך העיצוב הם מסומנים לבד.", "After a design-doc publish they are marked by themselves.")}</span>
      </div>
      <WindowedRows items={publish} step={20} render={row} />
      <PublishFolderPanel approved={keysOf(publish)} reload={reload} withBatch={false} />
      <h2>{L("פורסמו", "Published")} ({keysOf(published)})</h2>
      {!published.length && <p className="muted small">{L("עוד לא פורסם אף עיצוב מאושר.", "No approved design has been published yet.")}</p>}
      {shownPublished.map(row)}
      {published.length > PUBLISHED_SHOWN && (
        <Button type="button" className="ghost dtab-more" aria-expanded={allPublished} onClick={() => setAllPublished((v) => !v)}>
          {allPublished ? L("הצג פחות", "Show fewer") : L(`הצג הכול (${published.length})`, `Show all (${published.length})`)}
        </Button>
      )}
    </div>
  );
}
