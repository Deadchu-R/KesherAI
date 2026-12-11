/**
 * The Designs canvas (Roee, 7.12): design approvals laid out like a Claude "Design" artifact, where Roee is signed in
 * (the public design site cannot approve safely: anyone with its link could press). ONE big zoomable, pannable board
 * for every design (Roee, 8.12): the approvals row on top, then a row per category, and a category bar that jumps
 * between the rows (canvas-math.js rowsLayout / rowView / rowAt, shared with the site); each proposal is an artboard with a small label above (title, route, date, state chip, the
 * "newest" marker), its 390 px phone picture next to its 1280 px desktop picture (no "tap to open"), and the older
 * version beside it for a redesign. Under the label sits a fixed-size bar (never zoomed: 44 px buttons on the phone at
 * any zoom, 12 px between Approve and Reject) with Approve / Reject / Publish to folder; a decision waits 8 s with Undo
 * before it goes to the PC.
 *
 * Zoom and pan behave like Figma: wheel or Ctrl+wheel zooms toward the cursor (a trackpad's sideways scroll pans), drag
 * or Space+drag pans, one finger pans and two fingers pinch on the phone, the floating toolbar has − / % / + / fit /
 * 100%, and the keys + − 0 1 and the arrows work while the canvas has focus. The math is shared with the public site
 * (packages/shared canvas-view.ts); each category keeps its own view for the session. Every button is a direct API
 * call (routes/design-proposals.ts), never a chat message, so it works the same on the phone (remote) and as the chat
 * card (`mode="inline"`) and panel (`mode="page"`).
 *
 * Design canvas v2 (Roee, 8.12): the rows are real categories (chat, tools, editors, engines, models, devices, autonomy...;
 * shared design-categories.ts), the board holds every designed screen (the proposals and the earlier Claude designs of
 * the Design page), a category sidebar on the canvas itself jumps to a row (a drawer on a phone and in the chat card),
 * the filters (everything / recently approved / not yet approved, a date range, a category) hide boards and the rows
 * re-pack, and a board's Approve / Reject bar shows only for the selected or hovered board, always under it.
 *
 * Load (2026-12-07, Roee: it barely opened with 176+ approved designs): the frame and skeleton boards show at once;
 * the list is the small canvas index (`?fields=canvas`, a few KB, 304 when unchanged); only artboards in sight are
 * drawn; each frame shows a small WebP (`?size=thumb`, made once on the PC) and loads the full PNG only once the
 * zoom draws it larger than that (`canvasPicture`), after the zoom settles. Picture URLs carry their render version,
 * so the browser keeps them until a new render.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ARTBOARD, artboardSize, barPlacement, barVisible, boardAt, CANVAS_BAR, CANVAS_FILTER_ALL, canvasRowOptions, designBoardsToProposals, designCategoryName, isCanvasFilterOff, safeCanvasFilter, type CanvasFilter, canvasPicture, CANVAS_START, CANVAS_UNDO_MS, CANVAS_ZOOM, CANVAS_ZOOM_PRESETS, canvasActions, manualDesignPrompt, canvasRows, clampZoom, CANVAS_RECENT_DAYS, DESIGN_CATEGORIES,
  fitView, keyView, nextProposalState, panBy, pinchView, PROPOSAL_STATE_WORDS, safeCanvasProposals, safeCanvasView,
  canvasUndoSecondsLeft, renderPlaceholder, wheelZoomFactor, zoomAt, zoomTo, type CanvasArtboard, type CanvasProposal, type CanvasRow, type CanvasView, type DesignProposalState,
} from "@kesher/shared";
// The row layout, culling and jump maths are shared with the public design site (pure, tested in tools/design).
import { rowAt, rowsLayout, rowView, visibleInRows, worldView, type View as MathView } from "../../../../tools/design/site/canvas-math.js";
import { api, ApiError, withToken } from "../api";
import { categoryStyle } from "../category-hue";
import { getLocale } from "../i18n";
import { Segmented } from "../ui/Segmented";
import { EmptyState, ErrorRetry } from "../ui/StateViews";
import { toast } from "../library";
import { startPolling } from "../poll";
import { closePanel, openSurface } from "../ArtifactPanel";
import { clipboardWrite } from "../clipboard";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import "./design-canvas.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
};
/** A proposal's picture: the small WebP or the full PNG, with its render version so the browser may keep it. */
const shot = (p: CanvasProposal, vp: "phone" | "desktop", size: "thumb" | "full") => {
  // An earlier Claude design: its picture's own path (already versioned); it has no small copy.
  if (p.pics) return p.pics[vp] ? withToken(p.pics[vp]!) : "";
  const q = [size === "thumb" ? "size=thumb" : "", p.v ? `v=${encodeURIComponent(p.v)}` : ""].filter(Boolean).join("&");
  return withToken(`/api/design-proposals/${encodeURIComponent(p.id)}/shot/${vp}${q ? `?${q}` : ""}`);
};
/** How long the zoom must rest before full pictures load (a pinch or wheel does not start dozens of downloads). */
const SETTLE_MS = 220;

/** Where the board's view is kept for the session (the canvas opens where it was left). */
const VIEW_KEY = "kesher.designCanvas.view";
/** Where the filter is kept for the session. */
const FILTER_KEY = "kesher.designCanvas.filter";
/** A pointer that moved less than this was a tap (selects an artboard), not a drag. */
const TAP_PX = 6;

/** The filter kept for this session (no filter when none or broken). */
function readFilter(): CanvasFilter {
  try {
    const raw = sessionStorage.getItem(FILTER_KEY);
    return raw ? safeCanvasFilter(JSON.parse(raw)) : CANVAS_FILTER_ALL;
  } catch {
    return CANVAS_FILTER_ALL;
  }
}

/** The view kept for this session, or undefined (the board then opens with its first rows fitted). */
function readView(): CanvasView | undefined {
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    return raw ? safeCanvasView(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

/** A decision waiting for its 8 s undo window. */
interface Pending {
  action: "approve" | "reject";
  state: DesignProposalState;
  title: string;
  deadline: number;
}

/**
 * Sends one decision. Approving a design whose screen and task already have an approved one needs the owner's choice:
 * the PC answers `approved-exists` and this returns "choose".
 */
async function decide(id: string, body: { state: DesignProposalState; approved?: "replace" | "keep" }): Promise<"done" | "choose"> {
  try {
    await api(`/api/design-proposals/${encodeURIComponent(id)}/decide`, { method: "POST", body });
    return "done";
  } catch (e) {
    if (e instanceof ApiError && e.code === "approved-exists") return "choose";
    throw e;
  }
}

/**
 * The proposals, refreshed every 20 s (5 s while pictures render; paused while the page is hidden). `error` is what failed on the last read
 * ("" when it worked); a failed first read leaves `items` empty, a later one keeps the last list on screen.
 */
function useCanvasProposals(): { items: CanvasProposal[] | null; error: string; reload: () => void } {
  const [own, setOwn] = useState<CanvasProposal[] | null>(null);
  const [boards, setBoards] = useState<CanvasProposal[]>([]);
  const [error, setError] = useState("");
  const reload = useCallback(() => void api<{ items?: unknown }>("/api/design-proposals?fields=canvas").then(
    (r) => { setOwn(safeCanvasProposals(r?.items)); setError(""); },
    (e) => { setOwn((cur) => cur ?? []); setError((e as Error)?.message || "?"); },
  ), []);
  // The earlier Claude designs (the Design page's boards): read slowly, they change only when a render ran. A PC without
  // them (or an old one) just adds nothing.
  useEffect(() => {
    return startPolling(() => void api<{ boards?: unknown }>("/api/design").then((r) => setBoards(designBoardsToProposals(r?.boards)), () => undefined), 120_000, { whenHidden: "pause" });
  }, []);
  const items = useMemo(() => (own === null ? null : boards.length ? [...own, ...boards] : own), [own, boards]);
  // While pictures are being rendered, every 5 s, so each one appears soon after it is taken.
  const rendering = !!items?.some((p) => p.render === "waiting");
  useEffect(() => {
    return startPolling(reload, rendering ? 5_000 : 20_000, { whenHidden: "pause" });
  }, [reload, rendering]);
  return { items, error, reload };
}

/** What a failed read shows: what failed and one "Try again" (not the empty state). */
function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="card dcv-error" data-testid="dcv-error">
      <ErrorRetry what={L("לא הצלחתי לטעון את רשימת העיצובים מהמחשב", "Could not load the design list from the PC")} why={error} onRetry={onRetry} />
    </div>
  );
}

/** Nothing to decide: say so, and what to do next (ask Gemini to design: copy its prompt for 1, 3 or 5 tasks). */
function EmptyCanvas() {
  const copy = (n: number) => void clipboardWrite(manualDesignPrompt("A", n)).then(() => toast(L("ההנחיה הועתקה: הדביקו בצ'אט של Gemini עם המחבר של KesherAI", "Prompt copied: paste it into a Gemini chat with the KesherAI connector")), () => toast(L("ההעתקה נכשלה", "Copy failed")));
  return (
    <div className="dcv-empty" data-testid="dcv-empty" dir="auto">
      <p className="stack">
        <strong>{L("אין עיצובים שממתינים לאישור או לפרסום.", "Nothing waits for approval or to publish.")}</strong>
        <span className="small muted">{L("הבא בתור: לבקש מ-Gemini לעצב. העתיקו הנחיה והדביקו בצ'אט של Gemini שהמחבר של KesherAI מחובר בו; ההצעות יופיעו כאן.", "Next: ask Gemini to design. Copy a prompt into a Gemini chat with the KesherAI connector on; its proposals show up here.")}</span>
      </p>
      <div className="row wrap dcv-chips">
        {[1, 3, 5].map((n) => <button key={n} type="button" onClick={() => copy(n)}>⧉ {n === 1 ? L("הנחיה למשימה אחת", "Prompt for 1 task") : L(`הנחיה ל-${n} משימות`, `Prompt for ${n} tasks`)}</button>)}
        <a className="button" href="#/task-inbox?design">{L("לשונית העיצובים", "Designs tab")} ›</a>
      </div>
    </div>
  );
}

/** The label above an artboard (canvas pixels: it zooms with the pictures). */
function ArtLabel({ p, newest, side }: { p: CanvasProposal; newest: boolean; side?: "old" | "new" }) {
  const [he, en, tone] = PROPOSAL_STATE_WORDS[p.state] ?? ["", "", ""];
  return (
    <div className="dcv-label" dir="auto">
      {side && <span className={`dcv-sidetag ${side}`}>{side === "old" ? L("גרסה קודמת", "Previous") : L("חדש", "New")}</span>}
      <strong className="dcv-title">{p.title}</strong>
      {p.screen && <bdi className="dcv-route" dir="auto">{p.screen}</bdi>}
      {p.receivedAt && <span className="dcv-date">{when(p.receivedAt)}</span>}
      <span className={`dcv-chip ${tone}`}>{L(he, en)}</span>
      {newest && <span className="dcv-newest">🆕 {L("הכי חדש", "Newest")}</span>}
    </div>
  );
}

/**
 * What a frame without pictures says, instead of an endless "Rendering…": rendering now, paused while a game runs (it
 * goes on a few minutes after the game closes), waiting in the queue (how many
 * before it), no browser on the PC, or failed; the last two with "Render again" (it also restarts the others that
 * waited). The canvas list refreshes by itself, so the pictures appear without reloading.
 */
function NoPicture({ p, onRender }: { p: CanvasProposal; onRender: (id: string) => void }) {
  const ph = renderPlaceholder(p);
  if (!ph) return null;
  const again = <button type="button" className="dcv-render-again" data-testid={`dcv-render-${p.id}`} onClick={() => onRender(p.id)}>↻ {L("צלם שוב", "Render again")}</button>;
  return (
    <div className={`dcv-nopic ${ph.kind}`} dir="auto" data-render={ph.kind}>
      {ph.kind === "now" && <span>{L("מצלם עכשיו…", "Rendering now…")}</span>}
      {ph.kind === "game" && <span>{L("מושהה בגלל משחק", "Paused for a game")}</span>}
      {ph.kind === "queue" && <span>{ph.ahead ? L(`ממתין בתור (${ph.ahead} לפניו)`, `Waiting in the queue (${ph.ahead} before it)`) : L("ממתין בתור לצילום", "Waiting in the queue")}</span>}
      {ph.kind === "no-browser" && <>
        <strong>{L("אין במחשב דפדפן לצילום העיצוב", "No browser on the PC to render this design")}</strong>
        <span className="small">{L("צריך Microsoft Edge או Google Chrome. אחרי ההתקנה לחצו \"צלם שוב\".", "It needs Microsoft Edge or Google Chrome. After installing one, press \"Render again\".")}</span>
        {again}
      </>}
      {ph.kind === "failed" && <><span>{L("הצילום נכשל", "Render failed")}</span>{again}</>}
    </div>
  );
}

/**
 * One proposal's phone and desktop pictures side by side (a placeholder until they are rendered). The small picture is
 * always under the full one, so zooming in never shows an empty frame while the PNG comes.
 */
function Pair({ p, zoom, onRender }: { p: CanvasProposal; zoom: number; onRender: (id: string) => void }) {
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const pic = (vp: "phone" | "desktop") => {
    const alt = `${p.title} · ${vp === "phone" ? L("טלפון", "Phone") : L("מחשב", "Desktop")}`;
    return (
      <div className={`dcv-frame ${vp}`} style={{ width: ARTBOARD[vp], height: ARTBOARD.picH }}>
        {p.pics
          ? (p.pics[vp] ? <img src={shot(p, vp, "full")} alt={alt} decoding="async" draggable={false} loading="lazy" /> : <div className="dcv-nopic" dir="auto"><span>{L("אין תמונה לתצוגה הזו", "No picture for this view")}</span></div>)
          : p.render === "done"
          ? <>
            <img src={shot(p, vp, "thumb")} alt={alt} decoding="async" draggable={false} />
            {canvasPicture(vp, zoom, dpr) === "full" && <img className="dcv-full" src={shot(p, vp, "full")} alt="" aria-hidden decoding="async" draggable={false} />}
          </>
          : <NoPicture p={p} onRender={onRender} />}
      </div>
    );
  };
  return <div className="dcv-pair" style={{ gap: ARTBOARD.gap }}>{pic("phone")}{pic("desktop")}</div>;
}

/** A single comment on an artboard (kept locally per proposal id). */
interface CanvasComment {
  id: string;
  text: string;
  at: string;
}

const COMMENTS_KEY = "kesher.designCanvas.comments";
function readComments(): Record<string, CanvasComment[]> {
  try {
    const raw = localStorage.getItem(COMMENTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, CanvasComment[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!Array.isArray(v)) continue;
      out[k] = v.filter((c): c is CanvasComment => typeof c === "object" && c !== null && typeof (c as CanvasComment).text === "string");
    }
    return out;
  } catch {
    return {};
  }
}
function writeComments(all: Record<string, CanvasComment[]>) {
  try { localStorage.setItem(COMMENTS_KEY, JSON.stringify(all)); } catch { /* storage off */ }
}

/** Comment thread overlay for one artboard: fixed-size like the action bar, never zoomed. */
function CommentThread({ id, visible }: { id: string; visible: boolean }) {
  const [all, setAll] = useState<Record<string, CanvasComment[]>>(readComments);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const list = all[id] ?? [];
  const add = () => {
    const t = draft.trim();
    if (!t) return;
    const next: CanvasComment = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text: t, at: new Date().toISOString() };
    const updated = { ...all, [id]: [...list, next] };
    setAll(updated);
    writeComments(updated);
    setDraft("");
  };
  if (!visible && !open) return null;
  return (
    <div className={`dcv-comments${open ? " open" : ""}`} dir="auto">
      {!open ? (
        <button type="button" className="dcv-comments-toggle" onClick={() => setOpen(true)}>
          💬 {list.length ? L(`${list.length} הערות`, `${list.length} comments`) : L("הערה", "Comment")}
        </button>
      ) : (
        <>
          <div className="dcv-comments-head">
            <span className="dcv-comments-title">{L("הערות", "Comments")}</span>
            <button type="button" className="ghost" onClick={() => setOpen(false)}>✕</button>
          </div>
          <div className="dcv-comments-list">
            {list.length === 0 && <span className="muted small">{L("אין עדיין הערות", "No comments yet")}</span>}
            {list.map((c) => (
              <div key={c.id} className="dcv-comment">
                <span className="dcv-comment-text">{c.text}</span>
                <span className="dcv-comment-date muted small">{when(c.at)}</span>
              </div>
            ))}
          </div>
          <form className="dcv-comments-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={L("כתוב הערה…", "Write a comment…")}
              maxLength={400}
            />
            <button type="submit" className="primary" disabled={!draft.trim()}>↑</button>
          </form>
        </>
      )}
    </div>
  );
}

/** An artboard on the canvas: the label, the pictures, then room for the fixed bar; old before new for a redesign. */
function Artboard({ a, x, y, selected, zoom, onRender, hovered }: { a: CanvasArtboard; x: number; y: number; selected: boolean; zoom: number; onRender: (id: string) => void; hovered: boolean }) {
  const col = (p: CanvasProposal, side?: "old" | "new", isNewest = false) => (
    <div className="dcv-col">
      <div style={{ height: ARTBOARD.label }}><ArtLabel p={p} newest={isNewest} {...(side ? { side } : {})} /></div>
      <Pair p={p} zoom={zoom} onRender={onRender} />
      {/* Room under the pictures for the fixed bar (never over them). */}
      <div style={{ height: ARTBOARD.bar }} aria-hidden />
    </div>
  );
  return (
    <div className={`dcv-art${selected ? " sel" : ""}${a.old ? " redesign" : ""}`} style={{ left: x, top: y, gap: ARTBOARD.between }} data-id={a.p.id}>
      {a.old && col(a.old, "old")}
      {col(a.p, a.old ? "new" : undefined, a.newest)}
      <CommentThread id={a.p.id} visible={selected || hovered} />
    </div>
  );
}

/** What shows while the list comes: the canvas frame with a few grey artboards (screen pixels, not zoomed). */
function Skeleton() {
  return (
    <div className="dcv-skel" data-testid="dcv-skeleton" aria-busy="true" aria-label={L("טוען עיצובים…", "Loading designs…")}>
      {[0, 1, 2].map((i) => <div key={i} className="dcv-skel-art"><span className="dcv-skel-line" /><span className="dcv-skel-pic phone" /><span className="dcv-skel-pic desktop" /></div>)}
    </div>
  );
}

/** The fixed-size action bar of one artboard (never zoomed). */
function ActionBar({ p, pending, busy, onAct, onUndo, onFolder, onHover, style }: {
  p: CanvasProposal; pending?: Pending; busy: boolean; style?: CSSProperties; onHover?: (id: string | null) => void;
  onAct: (p: CanvasProposal, a: "approve" | "reject") => void; onUndo: (id: string) => void; onFolder: (p: CanvasProposal) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);
  if (pending) {
    return (
      <div className="dcv-bar" style={style} role="group" aria-label={p.title} dir="auto" data-testid={`dcv-bar-${p.id}`} {...(onHover ? { onPointerEnter: () => onHover(p.id), onPointerLeave: () => onHover(null) } : {})}>
        <span className="dcv-bar-text">{pending.action === "approve" ? L("✓ מאושר", "✓ Approved") : L("✕ נדחה", "✕ Rejected")}</span>
        <button type="button" onClick={() => onUndo(p.id)}>↶ {L("בטל", "Undo")} ({canvasUndoSecondsLeft(pending.deadline, now)})</button>
      </div>
    );
  }
  const acts = canvasActions(p.state);
  if (!acts.length) return null;
  return (
    <div className="dcv-bar" style={style} role="group" aria-label={p.title} dir="auto" data-testid={`dcv-bar-${p.id}`} {...(onHover ? { onPointerEnter: () => onHover(p.id), onPointerLeave: () => onHover(null) } : {})}>
      {acts.includes("approve") && <button type="button" className="primary" data-testid={`dcv-approve-${p.id}`} disabled={busy} onClick={() => onAct(p, "approve")}>✓ {L("אשר", "Approve")}</button>}
      {acts.includes("reject") && <button type="button" className="dcv-reject" disabled={busy} onClick={() => onAct(p, "reject")}>✕ {L("דחה", "Reject")}</button>}
      {acts.includes("folder") && <button type="button" disabled={busy} onClick={() => onFolder(p)}>📁 {p.state === "folder" ? L("כתוב שוב לתיקייה", "Write to folder again") : L("פרסם לתיקייה", "Publish to folder")}</button>}
    </div>
  );
}

/** The app's view ({x, y, zoom}) as canvas-math's ({x, y, s}), and back. */
const toS = (v: CanvasView): MathView => ({ x: v.x, y: v.y, s: v.zoom });
const fromS = (v: MathView): CanvasView => ({ x: v.x, y: v.y, zoom: clampZoom(v.s) });
/** Screen pixels around the viewport whose boards are drawn too (a pan shows them at once). */
const NEAR_PX = 300;
/** Boards drawn narrower than this get no DOM (their row's band and label stand for them). */
const MIN_BOARD_PX = 16;

/**
 * The canvas: ONE board with every design (Roee, 8.12). Each category is a row (its label at the row's start, its
 * designs along it), the approvals row on top; the category bar jumps to a row (a smooth pan and zoom) and marks the
 * row in view. Only the rows and boards near the screen are drawn (canvas-math.js visibleInRows); a pan or zoom changes
 * one transform on the world layer.
 *
 * @param mode - `page` (the #/design page and the chat's side panel: tall) or `inline` (the card in a chat message: short).
 */
export function DesignCanvas({ mode = "page", onOpenPanel }: { mode?: "page" | "inline"; onOpenPanel?: () => void }) {
  const { items, error, reload } = useCanvasProposals();
  const [presets, setPresets] = useState(false);
  const he = getLocale() === "he";
  // The filter (kept for the session): it hides boards and the rows re-pack (an empty row is dropped while a filter is on).
  const [filter, setFilterState] = useState(readFilter);
  const refit = useRef(false);
  const setFilter = useCallback((next: CanvasFilter) => {
    refit.current = true;
    setFilterState(next);
    try { sessionStorage.setItem(FILTER_KEY, JSON.stringify(next)); } catch { /* storage off: the filter is not kept */ }
  }, []);
  const filtering = !isCanvasFilterOff(filter);
  const rows = useMemo(() => {
    const all = canvasRows(items ?? [], canvasRowOptions(filter, Date.now()));
    return filtering ? all.filter((r) => r.boards.length) : all;
  }, [items, filter, filtering]);
  const [drawer, setDrawer] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const boards = useMemo(() => rows.flatMap((r) => r.boards), [rows]);
  const lay = useMemo(() => rowsLayout(rows.map((r) => r.boards.map((b) => artboardSize(!!b.old))), { rtl: he }), [rows, he]);
  const content = { w: Math.max(1, lay.w), h: Math.max(1, lay.h) };

  const stage = useRef<HTMLDivElement>(null);
  const loaded = items !== null;
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [kept] = useState(readView);
  const [view, setViewState] = useState<CanvasView>(kept ?? CANVAS_START);
  const [anim, setAnim] = useState<false | "step" | "jump">(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  // The zoom the pictures follow: it changes only once the zoom has rested (full PNGs are picked by it).
  const [settledZoom, setSettledZoom] = useState(view.zoom);
  useEffect(() => {
    const t = setTimeout(() => setSettledZoom(view.zoom), SETTLE_MS);
    return () => clearTimeout(t);
  }, [view.zoom]);
  const setView = useCallback((next: CanvasView, animate: false | "step" | "jump" = false) => {
    setAnim(animate);
    setViewState(next);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => { try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* storage full or off: the view is not kept */ } }, 300);
    return () => clearTimeout(t);
  }, [view]);

  // The stage's size; the first time (no kept view) the board opens with its first rows fitted (no zoom-in).
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const read = () => setVp({ w: el.clientWidth, h: el.clientHeight });
    read();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
    // The stage exists only once the list has come (a loading placeholder before it).
  }, [loaded]);
  const started = useRef(!!kept);
  useEffect(() => {
    if (started.current || vp.w <= 0 || !boards.length) return;
    started.current = true;
    setView(fromS(rowView(lay, 0, vp)));
  }, [vp.w, vp.h, boards.length]);

  // A new filter lays the rows out again: the view goes back to the first row.
  useEffect(() => {
    if (!refit.current || vp.w <= 0 || !loaded) return;
    refit.current = false;
    if (rows.length) setView(fromS(rowView(lay, 0, vp)));
  }, [lay, vp.w, vp.h, loaded, rows.length, setView]);

  /** Glides to a row (the sidebar and PageUp/PageDown). */
  const jump = (i: number) => { if (lay.rows[i]) setView(fromS(rowView(lay, i, vp)), "jump"); };
  const active = rowAt(lay, toS(view), vp);
  const side = useRef<HTMLElement>(null);
  useEffect(() => {
    // Keeps the marked category in sight in the scrolling sidebar.
    const on = side.current?.querySelector<HTMLElement>("[aria-current=true]");
    on?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  // What is near the screen: rows (their bands and labels) and boards; the rest have no DOM.
  const near = useMemo(() => (vp.w ? visibleInRows(lay, worldView(toS(view), vp, NEAR_PX)) : { rows: [], boards: [] }), [lay, view, vp]);
  const shown = near.boards
    .map(([r, i]) => ({ a: rows[r]!.boards[i]!, box: lay.rows[r]!.boxes[i]! }))
    .filter((x) => x.box.w * view.zoom >= MIN_BOARD_PX);

  // ---- Decisions: 8 s to undo, then sent; flushed at once if the canvas closes. ----
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [busy, setBusy] = useState(false);
  const [choose, setChoose] = useState<CanvasProposal | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const commit = useCallback(async (id: string, pend: Pending) => {
    timers.current.delete(id);
    setPending((all) => { const { [id]: _gone, ...rest } = all; return rest; });
    try {
      if ((await decide(id, { state: pend.state })) === "choose") {
        const p = (items ?? []).find((x) => x.id === id);
        if (p) setChoose(p);
        return;
      }
      reload();
    } catch (e) {
      toast((e as Error).message);
    }
  }, [items, reload]);
  // "Render again" on a frame without pictures: the PC looks for a browser again and renders it (and the others waiting).
  const renderAgain = useCallback((id: string) => {
    void api<{ ahead?: number }>(`/api/design-proposals/${encodeURIComponent(id)}/render`, { method: "POST" }).then(
      () => { toast(L("נשלח לצילום", "Sent to render")); reload(); },
      (e) => toast((e as Error).message),
    );
  }, [reload]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => {
    // Closing the canvas sends what is still waiting (an approval is never lost by leaving the page).
    for (const [id, t] of timers.current) {
      clearTimeout(t);
      const pend = pendingRef.current[id];
      if (pend) void decide(id, { state: pend.state }).catch(() => undefined);
    }
  }, []);
  const act = (p: CanvasProposal, action: "approve" | "reject") => {
    const next = nextProposalState(p.state, action);
    if ("error" in next) return toast(next.error);
    const pend: Pending = { action, state: next.state, title: p.title, deadline: Date.now() + CANVAS_UNDO_MS };
    setPending((all) => ({ ...all, [p.id]: pend }));
    timers.current.set(p.id, setTimeout(() => void commit(p.id, pend), CANVAS_UNDO_MS));
  };
  const undo = (id: string) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setPending((all) => { const { [id]: _gone, ...rest } = all; return rest; });
  };
  const folder = (p: CanvasProposal) => {
    setBusy(true);
    void api<{ folder?: { path?: string } }>(`/api/design-proposals/${encodeURIComponent(p.id)}/publish-folder`, { method: "POST", body: {} })
      .then((r) => { toast(L("נכתב לתיקייה", "Written to the folder") + (r?.folder?.path ? `: ${r.folder.path}` : "")); reload(); }, (e) => toast((e as Error).message))
      .finally(() => setBusy(false));
  };
  const pickApproved = (c: "replace" | "keep") => {
    if (!choose) return;
    setBusy(true);
    void decide(choose.id, { state: "accepted", approved: c })
      .then(() => { toast(c === "replace" ? L("אושר: מחליף את העיצוב הקודם", "Approved: replaces the earlier design") : L("אושר: שני העיצובים נשמרו", "Approved: both designs kept")); setChoose(null); reload(); }, (e) => toast((e as Error).message))
      .finally(() => setBusy(false));
  };

  // ---- Zoom and pan: wheel, pointers (drag, Space+drag, one finger, pinch), keys. ----
  /** Space held: the cursor shows the hand (any drag pans; Space+drag also works over a picture). */
  const [space, setSpace] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = local(e);
      const v = viewRef.current;
      // A trackpad's two-finger scroll (sideways part, no Ctrl) and Shift+wheel pan; everything else zooms to the cursor.
      if (!e.ctrlKey && !e.metaKey && (e.shiftKey || Math.abs(e.deltaX) > 0.5)) setView(panBy(v, -(e.shiftKey ? e.deltaY || e.deltaX : e.deltaX), e.shiftKey ? 0 : -e.deltaY));
      else setView(zoomAt(v, wheelZoomFactor(e.deltaY, e.deltaMode), at.x, at.y));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [setView, loaded]);
  const isControl = (t: EventTarget | null) => t instanceof Element && !!t.closest("button, a, input, select, textarea, .dcv-bar, .dcv-tools, .dcv-float");
  const onPointerDown = (e: React.PointerEvent) => {
    if (isControl(e.target) || (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1)) return;
    setPresets(false);
    stage.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    moved.current = 0;
    setAnim(false);
  };
  /** The boards' boxes for hit tests; the hovered or selected one reaches down over its bar, so the pointer can get to it. */
  const hitBoxes = () => shown.map(({ a, box }) => {
    const bar = a.p.id === hoverId || a.p.id === selected ? (CANVAS_BAR.h + CANVAS_BAR.gap) / viewRef.current.zoom : 0;
    return { id: a.p.id, box: { ...box, h: box.h + bar } };
  });
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) {
      // A mouse over the board (not pressed): the board whose bar may show. A bar or button keeps what it had.
      if (e.pointerType === "mouse" && !isControl(e.target)) setHoverId(boardAt(viewRef.current, local(e), hitBoxes()) ?? null);
      return;
    }
    const at = local(e);
    const others = [...pointers.current.entries()].filter(([id]) => id !== e.pointerId);
    if (others.length === 1) {
      const o = others[0]![1];
      setView(pinchView(viewRef.current, [prev, o], [at, o]));
    } else if (others.length === 0) {
      setView(panBy(viewRef.current, at.x - prev.x, at.y - prev.y));
    }
    moved.current += Math.hypot(at.x - prev.x, at.y - prev.y);
    pointers.current.set(e.pointerId, at);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const at = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    if (!at || moved.current > TAP_PX || pointers.current.size) return;
    // A tap selects the artboard under it (its bar then also shows at the bottom when the board is drawn small).
    const v = viewRef.current;
    setSelected(boardAt(v, at, hitBoxes()) ?? null);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== stage.current) return;
    if (e.key === " ") { setSpace(true); e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "PageUp" || e.key === "PageDown") { e.preventDefault(); jump(Math.max(0, active + (e.key === "PageDown" ? 1 : -1))); return; }
    const next = keyView(view, e.key, vp, content, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    setView(next, e.key.length === 1 ? "step" : false);
  };
  const center = () => ({ x: vp.w / 2, y: vp.h / 2 });
  const zoomBtn = (f: number) => { const c = center(); setView(zoomAt(view, f, c.x, c.y), "step"); };

  const sel = boards.find((b) => b.p.id === selected);
  const dot = 24 * view.zoom * (view.zoom < 0.5 ? 4 : 1);
  const stageStyle: CSSProperties = { backgroundSize: `${dot}px ${dot}px`, backgroundPosition: `${view.x}px ${view.y}px` };
  const pendingList = Object.entries(pending);
  const rowName = (r: CanvasRow) => (r.approvals ? L("ממתינים לאישור", "Waiting for approval") : designCategoryName(r.name, he));
  // The bars that are drawn (selected or hovered boards only, under the board); a selected board whose bar has no room
  // there gets its bar in the floating strip instead.
  const bars = shown.flatMap(({ a, box }) => {
    const id = a.p.id;
    if (!barVisible({ zoom: view.zoom, selected: id === selected, hovered: id === hoverId, actions: !!pending[id] || canvasActions(a.p.state).length > 0 })) return [];
    const col = { x: a.old ? box.x + box.w - artboardSize(false).w : box.x, y: box.y, w: artboardSize(false).w, h: box.h };
    const at = barPlacement(view, col, vp);
    return at ? [{ a, at }] : [];
  });
  const stripBar = sel && !bars.some((b) => b.a.p.id === sel.p.id);
  const filterSet = (patch: Partial<CanvasFilter>) => setFilter({ ...filter, ...patch });

  return (
    <div className={`dcv dcv-${mode}`}>
      <div className="row dcv-head">
        {loaded && (rows.length > 0 || filtering) && (
          <button type="button" className="dcv-menu-btn" data-testid="dcv-menu" aria-expanded={drawer} aria-controls="dcv-side" onClick={() => setDrawer((o) => !o)}>
            ☰ <span className="dcv-menu-name" dir="auto">{active >= 0 && rows[active] ? rowName(rows[active]!) : L("קטגוריות", "Categories")}</span>
          </button>
        )}
        {loaded && (
          <div className="dcv-filters" role="group" aria-label={L("סינון", "Filters")} data-testid="dcv-filters">
            <Segmented aria-label={L("אילו עיצובים", "Which designs")} value={filter.status} onChange={(status) => filterSet({ status })}
              options={[
                { id: "all" as const, label: L("הכול", "Everything") },
                { id: "recent" as const, label: L("אושרו לאחרונה", "Recently approved"), title: L(`אושרו או פורסמו ב-${CANVAS_RECENT_DAYS} הימים האחרונים`, `Approved or published in the last ${CANVAS_RECENT_DAYS} days`) },
                { id: "notYet" as const, label: L("טרם אושרו", "Not yet approved"), title: L("ממתינים, דורשים שינוי או נדחו", "Waiting, needing changes or rejected") },
              ]} />
            <label className="dcv-date"><span>{L("מתאריך", "From")}</span><input type="date" value={filter.from} max={filter.to || undefined} data-testid="dcv-from" onChange={(e) => filterSet({ from: e.target.value })} /></label>
            <label className="dcv-date"><span>{L("עד תאריך", "To")}</span><input type="date" value={filter.to} min={filter.from || undefined} data-testid="dcv-to" onChange={(e) => filterSet({ to: e.target.value })} /></label>
            <label className="dcv-date"><span>{L("קטגוריה", "Category")}</span>
              <select value={filter.category} data-testid="dcv-category" onChange={(e) => filterSet({ category: e.target.value })}>
                <option value="">{L("כל הקטגוריות", "All categories")}</option>
                {DESIGN_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{he ? c.he : c.en}</option>)}
              </select>
            </label>
            {filtering && <button type="button" data-testid="dcv-filter-reset" onClick={() => setFilter(CANVAS_FILTER_ALL)}>✕ {L("נקה סינון", "Clear filters")}</button>}
          </div>
        )}
        {onOpenPanel && <button type="button" className="dcv-open" data-testid="dcv-open-panel" onClick={onOpenPanel}>⛶ {L("פתח בחלון הצד", "Open in the panel")}</button>}
        {mode === "inline" && <a className="button dcv-open" href="#/design">{L("פתח בעמוד", "Open as page")} ›</a>}
      </div>
      {error && <LoadError error={error} onRetry={reload} />}
      <div className="dcv-body" dir={he ? "rtl" : "ltr"}>
      {loaded && rows.length > 0 && (
        <nav ref={side} id="dcv-side" className={`dcv-side${drawer ? " open" : ""}`} data-testid="dcv-side" aria-label={L("קטגוריות", "Categories")}>
          {rows.map((r, i) => (
            <button key={r.key} type="button" aria-current={i === active} className={`dcv-sidebtn cat-coded${i === active ? " on" : ""}${r.approvals ? " dcv-approvals" : ""}`} style={categoryStyle(r.approvals ? "work" : r.name, document.documentElement.dataset.light === "1")} data-testid={r.approvals ? "dcv-chip-approvals" : `dcv-cat-${r.name}`} onClick={() => { jump(i); setSelected(null); setDrawer(false); }}>
              <span className="dcv-chip-name" dir="auto">{rowName(r)}</span> <span className="muted">({r.boards.length})</span>
            </button>
          ))}
        </nav>
      )}
      <div
        ref={stage}
        className={`dcv-stage${space ? " grab" : ""}`}
        style={stageStyle}
        dir="ltr"
        tabIndex={0}
        role="application"
        aria-roledescription={L("קנבס עיצובים", "Design canvas")}
        aria-label={L("קנבס העיצובים: גלגלת או צביטה לזום, גרירה להזזה, + − 0 1, חצים, PageUp/PageDown בין שורות", "Design canvas: wheel or pinch to zoom, drag to pan, + − 0 1, arrows, PageUp/PageDown between rows")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => { if (e.key === " ") setSpace(false); }}
        onBlur={() => setSpace(false)}
      >
        {!items && <Skeleton />}
        {loaded && !boards.length && !error && (filtering
          ? <div className="dcv-empty" data-testid="dcv-nomatch">
            <EmptyState icon="grid" text={L("אין עיצובים שמתאימים לסינון", "No designs match the filters")} action={{ label: L("נקה סינון", "Clear filters"), onClick: () => setFilter(CANVAS_FILTER_ALL) }} />
          </div>
          : <EmptyCanvas />)}
        {boards.length > 0 && (
          <div className={`dcv-world${anim === "step" ? " dcv-anim" : anim === "jump" ? " dcv-jump" : ""}`} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, width: content.w, height: content.h }}>
            {near.rows.map((i) => {
              const r = rows[i]!, row = lay.rows[i]!;
              return (
                <div key={r.key} className={`dcv-row${r.approvals ? " approvals" : ""}`} style={{ left: lay.rtl ? lay.w - row.w : 0, top: row.y, width: row.w, height: row.h }}>
                  <div className="dcv-rowlbl" dir={he ? "rtl" : "ltr"} style={{ width: row.label.w, [lay.rtl ? "right" : "left"]: 0 }}>
                    <h2 dir="auto">{rowName(r)}</h2>
                    <span>{r.boards.length ? L(`${r.boards.length} עיצובים`, `${r.boards.length} designs`) : L("אין עיצובים שממתינים", "Nothing waits")}</span>
                  </div>
                </div>
              );
            })}
            {shown.map(({ a, box }) => <Artboard key={a.p.id} a={a} x={box.x} y={box.y} selected={a.p.id === selected} hovered={a.p.id === hoverId} zoom={settledZoom} onRender={renderAgain} />)}
          </div>
        )}
        {/* The bars live outside the zoomed layer: always the same size, for the selected or hovered board only, always under it. */}
        <div className="dcv-overlay" dir={he ? "rtl" : "ltr"}>
          {bars.map(({ a, at }) => <ActionBar key={a.p.id} p={a.p} pending={pending[a.p.id]} busy={busy} onAct={act} onUndo={undo} onFolder={folder} onHover={setHoverId} style={{ left: at.left, top: at.top, maxWidth: at.maxWidth }} />)}
        </div>
        <div className="dcv-float" dir={he ? "rtl" : "ltr"}>
          {choose && (
            <div className="card stack dcv-choose" role="group" aria-label={L("כבר יש עיצוב מאושר", "An approved design exists")}>
              <span className="small" dir="auto">{L("כבר יש עיצוב מאושר למסך ולמשימה האלה. מה לעשות?", "This screen and task already have an approved design. What now?")}</span>
              <div className="row wrap dcv-btns">
                <button type="button" className="primary" autoFocus disabled={busy} onClick={() => pickApproved("replace")}>⇄ {L("החלף את המאושר", "Replace the approved one")}</button>
                <button type="button" disabled={busy} onClick={() => pickApproved("keep")}>⧉ {L("השאר את שניהם", "Keep both")}</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => setChoose(null)}>{L("ביטול", "Cancel")}</button>
              </div>
            </div>
          )}
          {sel && stripBar && (
            <div className="dcv-selbar">
              <span className="dcv-seltitle" dir="auto">{sel.p.title}</span>
              <ActionBar p={sel.p} pending={pending[sel.p.id]} busy={busy} onAct={act} onUndo={undo} onFolder={folder} />
            </div>
          )}
          {!stripBar && pendingList.length > 0 && (
            <div className="dcv-undo" role="status">
              {pendingList.slice(0, 3).map(([id, p]) => (
                <div key={id} className="row dcv-undo-row">
                  <span className="grow" dir="auto">{p.action === "approve" ? L("אושר", "Approved") : L("נדחה", "Rejected")}: {p.title}</span>
                  <button type="button" onClick={() => undo(id)}>↶ {L("בטל", "Undo")}</button>
                </div>
              ))}
            </div>
          )}
          <div className="dcv-tools" role="toolbar" aria-label={L("זום", "Zoom")}>
            <button type="button" aria-label={L("הקטנה", "Zoom out")} title="−" disabled={view.zoom <= CANVAS_ZOOM.min} onClick={() => zoomBtn(1 / CANVAS_ZOOM.step)}>−</button>
            <button type="button" className="dcv-pct" data-testid="dcv-zoom-pct" aria-haspopup="menu" aria-expanded={presets} aria-label={L(`זום ${Math.round(view.zoom * 100)}%: בחירת זום`, `Zoom ${Math.round(view.zoom * 100)}%: pick a zoom`)} onClick={() => setPresets((o) => !o)}>{Math.round(view.zoom * 100)}%</button>
            {presets && (
              <div className="dcv-presets" role="menu">
                {CANVAS_ZOOM_PRESETS.map((z) => <button key={z} type="button" role="menuitem" onClick={() => { const c = center(); setView(zoomTo(view, z, c.x, c.y), "step"); setPresets(false); }}>{Math.round(z * 100)}%</button>)}
                <button type="button" role="menuitem" onClick={() => { setView(fitView(content, vp), "step"); setPresets(false); }}>⤢ {L("התאם הכול", "Fit all")}</button>
              </div>
            )}
            <button type="button" aria-label={L("הגדלה", "Zoom in")} title="+" disabled={view.zoom >= CANVAS_ZOOM.max} onClick={() => zoomBtn(CANVAS_ZOOM.step)}>+</button>
            <button type="button" title="0" onClick={() => setView(fitView(content, vp), "step")}>⤢ {L("הכול", "Fit")}</button>
            <button type="button" title="1" onClick={() => { const c = center(); setView(zoomTo(view, 1, c.x, c.y), "step"); }}>100%</button>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

/** The chat card (`design_canvas_status`): the same canvas, short, with the same buttons acting directly, and "open in the panel". */
export function DesignCanvasCard({ item }: Partial<SurfaceCardProps>) {
  const open = () => openSurface(item ?? { surface: "design-canvas", kind: "design-canvas", id: "design-canvas", title: "Design canvas" });
  return <DesignCanvas mode="inline" onOpenPanel={open} />;
}

/** The chat's side panel / full screen: the canvas as a page. */
export function DesignCanvasPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🎨 {L("קנבס עיצובים", "Design canvas")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><DesignCanvas mode="page" /></div>
    </div>
  );
}
