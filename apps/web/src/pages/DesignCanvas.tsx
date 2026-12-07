/**
 * The Designs canvas (Roee, 7.12): design approvals laid out like a Claude "Design" artifact, where Roee is signed in
 * (the public design site cannot approve safely: anyone with its link could press). One big zoomable, pannable canvas
 * per category (tabs); each proposal is an artboard with a small label above (title, route, date, state chip, the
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
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ARTBOARD, artboardSize, boxVisible, CANVAS_ROW_W, CANVAS_START, CANVAS_UNDO_MS, CANVAS_ZOOM, canvasActions, canvasArtboards, canvasCategories,
  fitView, flowLayout, keyView, nextProposalState, panBy, pinchView, PROPOSAL_STATE_WORDS, safeCanvasProposals, safeCanvasView, toScreen,
  canvasUndoSecondsLeft, wheelZoomFactor, zoomAt, zoomTo, type CanvasArtboard, type CanvasProposal, type CanvasView, type DesignProposalState,
} from "@kesher/shared";
import { api, ApiError, withToken } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { startPolling } from "../poll";
import { closePanel } from "../ArtifactPanel";
import type { SurfacePanelProps } from "../surfaces";
import "./design-canvas.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
};
const shot = (id: string, vp: "phone" | "desktop") => withToken(`/api/design-proposals/${encodeURIComponent(id)}/shot/${vp}`);

/** Where each category's view is kept for the session (the canvas opens where it was left). */
const VIEWS_KEY = "kesher.designCanvas.views";
/** The on-screen width an artboard needs before its own bar is drawn over it; smaller ones use the bottom bar. */
const BAR_MIN_W = 220;
/** The fixed bar's height in screen pixels (44 px buttons and a little room). */
const BAR_H = 52;
/** A pointer that moved less than this was a tap (selects an artboard), not a drag. */
const TAP_PX = 6;

function readViews(): Record<string, CanvasView> {
  try {
    const raw = JSON.parse(sessionStorage.getItem(VIEWS_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, safeCanvasView(v)]));
  } catch {
    return {};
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

/** The proposals, refreshed every 20 s (paused while the page is hidden). */
function useCanvasProposals(): { items: CanvasProposal[] | null; reload: () => void } {
  const [items, setItems] = useState<CanvasProposal[] | null>(null);
  const reload = useCallback(() => void api<{ items?: unknown }>("/api/design-proposals?fields=summary").then((r) => setItems(safeCanvasProposals(r?.items)), () => setItems((cur) => cur ?? [])), []);
  useEffect(() => {
    return startPolling(reload, 20_000, { whenHidden: "pause" });
  }, [reload]);
  return { items, reload };
}

/** The label above an artboard (canvas pixels: it zooms with the pictures). */
function ArtLabel({ p, newest, side }: { p: CanvasProposal; newest: boolean; side?: "old" | "new" }) {
  const [he, en, tone] = PROPOSAL_STATE_WORDS[p.state] ?? ["", "", ""];
  return (
    <div className="dcv-label" dir="auto">
      {side && <span className={`dcv-side ${side}`}>{side === "old" ? L("גרסה קודמת", "Previous") : L("חדש", "New")}</span>}
      <strong className="dcv-title">{p.title}</strong>
      {p.screen && <bdi className="dcv-route" dir="auto">{p.screen}</bdi>}
      {p.receivedAt && <span className="dcv-date">{when(p.receivedAt)}</span>}
      <span className={`dcv-chip ${tone}`}>{L(he, en)}</span>
      {newest && <span className="dcv-newest">🆕 {L("הכי חדש", "Newest")}</span>}
    </div>
  );
}

/** One proposal's phone and desktop pictures side by side (a placeholder until they are rendered). */
function Pair({ p }: { p: CanvasProposal }) {
  const pic = (vp: "phone" | "desktop") => (
    <div className={`dcv-frame ${vp}`} style={{ width: ARTBOARD[vp], height: ARTBOARD.picH }}>
      {p.render === "done"
        ? <img src={shot(p.id, vp)} alt={`${p.title} · ${vp === "phone" ? L("טלפון", "Phone") : L("מחשב", "Desktop")}`} loading="lazy" decoding="async" draggable={false} />
        : <span className="dcv-nopic">{p.render === "failed" ? L("הצילום נכשל", "Render failed") : L("מצלם…", "Rendering…")}</span>}
    </div>
  );
  return <div className="dcv-pair" style={{ gap: ARTBOARD.gap }}>{pic("phone")}{pic("desktop")}</div>;
}

/** An artboard on the canvas: the label (and room for the fixed bar), then the pictures; old before new for a redesign. */
function Artboard({ a, x, y, selected }: { a: CanvasArtboard; x: number; y: number; selected: boolean }) {
  const col = (p: CanvasProposal, side?: "old" | "new", isNewest = false) => (
    <div className="dcv-col">
      <div style={{ height: ARTBOARD.label }}><ArtLabel p={p} newest={isNewest} {...(side ? { side } : {})} /></div>
      <div style={{ height: ARTBOARD.bar }} aria-hidden />
      <Pair p={p} />
    </div>
  );
  return (
    <div className={`dcv-art${selected ? " sel" : ""}${a.old ? " redesign" : ""}`} style={{ left: x, top: y, gap: ARTBOARD.between }} data-id={a.p.id}>
      {a.old && col(a.old, "old")}
      {col(a.p, a.old ? "new" : undefined, a.newest)}
    </div>
  );
}

/** The fixed-size action bar of one artboard (never zoomed). */
function ActionBar({ p, pending, busy, onAct, onUndo, onFolder, style }: {
  p: CanvasProposal; pending?: Pending; busy: boolean; style?: CSSProperties;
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
      <div className="dcv-bar" style={style} role="group" aria-label={p.title} dir="auto">
        <span className="dcv-bar-text">{pending.action === "approve" ? L("✓ מאושר", "✓ Approved") : L("✕ נדחה", "✕ Rejected")}</span>
        <button type="button" onClick={() => onUndo(p.id)}>↶ {L("בטל", "Undo")} ({canvasUndoSecondsLeft(pending.deadline, now)})</button>
      </div>
    );
  }
  const acts = canvasActions(p.state);
  if (!acts.length) return null;
  return (
    <div className="dcv-bar" style={style} role="group" aria-label={p.title} dir="auto">
      {acts.includes("approve") && <button type="button" className="primary" disabled={busy} onClick={() => onAct(p, "approve")}>✓ {L("אשר", "Approve")}</button>}
      {acts.includes("reject") && <button type="button" className="dcv-reject" disabled={busy} onClick={() => onAct(p, "reject")}>✕ {L("דחה", "Reject")}</button>}
      {acts.includes("folder") && <button type="button" disabled={busy} onClick={() => onFolder(p)}>📁 {p.state === "folder" ? L("כתוב שוב לתיקייה", "Write to folder again") : L("פרסם לתיקייה", "Publish to folder")}</button>}
    </div>
  );
}

/**
 * The canvas.
 *
 * @param mode - `page` (the #/design page and the chat's side panel: tall) or `inline` (the card in a chat message: short).
 */
export function DesignCanvas({ mode = "page" }: { mode?: "page" | "inline" }) {
  const { items, reload } = useCanvasProposals();
  const cats = useMemo(() => canvasCategories(items ?? []), [items]);
  const [cat, setCat] = useState<string | null>(null);
  const current = cat !== null && cats.some((c) => c.name === cat) ? cat : (cats[0]?.name ?? "");
  const boards = useMemo(() => canvasArtboards(items ?? [], current), [items, current]);
  const layout = useMemo(() => flowLayout(boards.map((b) => artboardSize(!!b.old)), CANVAS_ROW_W, ARTBOARD.between * 2), [boards]);

  const stage = useRef<HTMLDivElement>(null);
  const loaded = items !== null;
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [views, setViews] = useState<Record<string, CanvasView>>(readViews);
  const [anim, setAnim] = useState(false);
  const view = views[current] ?? CANVAS_START;
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback((next: CanvasView, animate = false) => {
    setAnim(animate);
    setViews((all) => ({ ...all, [current]: next }));
  }, [current]);
  useEffect(() => {
    try { sessionStorage.setItem(VIEWS_KEY, JSON.stringify(views)); } catch { /* storage full or off: the view is not kept */ }
  }, [views]);

  // The stage's size; the first time a category is shown (no kept view) it opens fitted.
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
  useEffect(() => {
    if (vp.w > 0 && boards.length && !views[current]) setView(fitView(layout.size, vp));
  }, [vp.w, vp.h, current, boards.length]);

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
    stage.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    moved.current = 0;
    setAnim(false);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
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
    const cx = (at.x - v.x) / v.zoom, cy = (at.y - v.y) / v.zoom;
    const i = layout.boxes.findIndex((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
    setSelected(i >= 0 ? boards[i]!.p.id : null);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== stage.current) return;
    if (e.key === " ") { setSpace(true); e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = keyView(view, e.key, vp, layout.size, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    setView(next, e.key.length === 1);
  };
  const center = () => ({ x: vp.w / 2, y: vp.h / 2 });
  const zoomBtn = (f: number) => { const c = center(); setView(zoomAt(view, f, c.x, c.y), true); };

  const he = getLocale() === "he";
  const sel = boards.find((b) => b.p.id === selected);
  const dot = 24 * view.zoom * (view.zoom < 0.5 ? 4 : 1);
  const stageStyle: CSSProperties = { backgroundSize: `${dot}px ${dot}px`, backgroundPosition: `${view.x}px ${view.y}px` };
  const pendingList = Object.entries(pending);

  if (!items) return <div className={`dcv dcv-${mode}`}><div className="page-loading" aria-busy="true" /></div>;
  return (
    <div className={`dcv dcv-${mode}`}>
      <div className="row dcv-head">
        {cats.length > 0 && (
          <div className="seg-pills dcv-cats" role="tablist" aria-label={L("קטגוריות", "Categories")}>
            {cats.map((c) => (
              <button key={c.name} type="button" role="tab" aria-selected={c.name === current} className={c.name === current ? "on" : ""} onClick={() => { setCat(c.name); setSelected(null); }}>
                <span dir="auto">{c.name || L("כללי", "General")}</span> <span className="muted">({c.waiting ? `${c.waiting}/${c.count}` : c.count})</span>
              </button>
            ))}
          </div>
        )}
        {mode === "inline" && <a className="button dcv-open" href="#/design">{L("פתח בעמוד", "Open as page")} ›</a>}
      </div>
      <div
        ref={stage}
        className={`dcv-stage${space ? " grab" : ""}`}
        style={stageStyle}
        dir="ltr"
        tabIndex={0}
        role="application"
        aria-roledescription={L("קנבס עיצובים", "Design canvas")}
        aria-label={L("קנבס העיצובים: גלגלת או צביטה לזום, גרירה להזזה, + − 0 1 וחצים", "Design canvas: wheel or pinch to zoom, drag to pan, + − 0 1 and arrows")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => { if (e.key === " ") setSpace(false); }}
        onBlur={() => setSpace(false)}
      >
        {!boards.length && <p className="dcv-empty muted" dir="auto">{L("אין עיצובים שממתינים להחלטה או לפרסום.", "No designs waiting for a decision or to publish.")}</p>}
        <div className={`dcv-world${anim ? " dcv-anim" : ""}`} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, width: layout.size.w, height: layout.size.h }}>
          {boards.map((b, i) => (boxVisible(view, layout.boxes[i]!, vp) ? <Artboard key={b.p.id} a={b} x={layout.boxes[i]!.x} y={layout.boxes[i]!.y} selected={b.p.id === selected} /> : null))}
        </div>
        {/* The bars live outside the zoomed layer: always the same size, placed under each artboard's (newest) label. */}
        <div className="dcv-overlay" dir={he ? "rtl" : "ltr"}>
          {boards.map((b, i) => {
            const box = layout.boxes[i]!;
            const newX = b.old ? box.x + box.w - (artboardSize(false).w) : box.x;
            const s = toScreen(view, { x: newX, y: box.y + ARTBOARD.label, w: artboardSize(false).w, h: ARTBOARD.picH });
            if (s.w < BAR_MIN_W || s.y < -BAR_H || s.y > vp.h - BAR_H || s.x + s.w < 0 || s.x > vp.w) return null;
            const left = Math.max(4, Math.min(s.x, vp.w - BAR_MIN_W));
            return <ActionBar key={b.p.id} p={b.p} pending={pending[b.p.id]} busy={busy} onAct={act} onUndo={undo} onFolder={folder} style={{ left, top: s.y, maxWidth: Math.max(BAR_MIN_W, Math.min(s.w, vp.w - left - 4)) }} />;
          })}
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
          {sel && (
            <div className="dcv-selbar">
              <span className="dcv-seltitle" dir="auto">{sel.p.title}</span>
              <ActionBar p={sel.p} pending={pending[sel.p.id]} busy={busy} onAct={act} onUndo={undo} onFolder={folder} />
            </div>
          )}
          {!sel && pendingList.length > 0 && (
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
            <span className="dcv-pct" aria-live="polite">{Math.round(view.zoom * 100)}%</span>
            <button type="button" aria-label={L("הגדלה", "Zoom in")} title="+" disabled={view.zoom >= CANVAS_ZOOM.max} onClick={() => zoomBtn(CANVAS_ZOOM.step)}>+</button>
            <button type="button" title="0" onClick={() => setView(fitView(layout.size, vp), true)}>⤢ {L("הכול", "Fit")}</button>
            <button type="button" title="1" onClick={() => { const c = center(); setView(zoomTo(view, 1, c.x, c.y), true); }}>100%</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The chat card (`design_canvas_status`): the same canvas, short, with the same buttons acting directly. */
export function DesignCanvasCard() {
  return <DesignCanvas mode="inline" />;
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
