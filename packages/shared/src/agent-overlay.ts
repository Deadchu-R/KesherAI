/**
 * The "agents are acting on this PC" overlay (0a autonomy, visible overlay), as one pure module: a frame (what the PC
 * says runs now) in, a view model out. The PC's always-on-top window (apps/desktop/src/agent-overlay.ts) and the
 * phone/remote app's slim top bar (apps/web/src/AgentOverlayBar.tsx) both draw this same view, so they never disagree.
 * No I/O, no timers: the caller passes the time.
 *
 * Not the same as packages/core/src/overlay-state.ts, which is the cursor/caption overlay of one computer-control task.
 */

import type { OverlayPhase } from "./overlay-state.js";

/** What is acting: self-work, a task-inbox run, or a computer-control task. */
export type OverlayRunKind = "selfwork" | "task" | "computer";

/** One thing running now, as the PC reports it. */
export interface OverlayRunFrame {
  kind: OverlayRunKind;
  /** The task id (or the self-work run id); what the Stop button sends back. */
  id: string;
  /** Its title: the owner's name for it, else the task's title or goal. */
  title: string;
  /** Who runs it, as a short name ("Antigravity", "המודל המקומי"). */
  executor: string;
  /** When it started (ms). */
  startedAt: number;
  /** The monitor it acts on (Electron display id), when known; else the one under the cursor. */
  display?: string;
  /** The run waits for the person (a computer-control task asking "needs you"): the overlay opens by itself. */
  waiting?: boolean;
  /** What a computer-control run does now (moving, clicking, typing, waiting for the person); absent = idle or not a computer run. */
  phase?: OverlayPhase;
}

/** What `/api/agent-overlay` returns. */
export interface AgentOverlayFrame {
  /** Settings: the overlay is on (default). */
  enabled: boolean;
  /** Everything runs is paused (the inbox is paused and self-work stopped) and nothing runs now. */
  paused: boolean;
  runs: OverlayRunFrame[];
  /** Seconds without a change after which the overlay shrinks to a dot by itself; 0 or absent = never. */
  autoMinSec?: number;
  /** The PC window was left shrunk to a dot (kept on the PC so it survives a restart). */
  pcMin?: boolean;
}

/** How big the overlay shows: the card, the thin row (phone bar only) or a small corner dot. */
export type OverlayMode = "full" | "row" | "dot";

/** One row the overlay draws. */
export interface OverlayRow {
  kind: OverlayRunKind;
  id: string;
  /** A short Hebrew title (at most {@link OVERLAY_TITLE_MAX} characters). */
  title: string;
  executor: string;
  /** "3:05" or "1:02:09". */
  elapsed: string;
  display?: string;
  /** Waits for the person. */
  waiting?: boolean;
  /** What a computer-control run does now. */
  phase?: OverlayPhase;
}

/** The overlay's view model. */
export interface AgentOverlayView {
  /** Whether to show anything: on, and something runs. */
  visible: boolean;
  rows: OverlayRow[];
  /** Runs past the rows shown ("+2"). */
  more: number;
  /** The headline: "3 סוכנים פועלים" / "סוכן פועל". */
  headHe: string;
  headEn: string;
  /** The monitor for the PC window (the first row's). */
  display?: string;
  /** Whether "Pause all" is worth showing (something runs). */
  canPause: boolean;
  /** Ids of the runs that wait for the person ("kind:id", sorted, comma-joined); "" when none. */
  waitingKey: string;
  /** How many wait. */
  waiting: number;
  /** Auto-shrink delay in seconds (0 = off), from the frame. */
  autoMinSec: number;
  /** The PC window's saved choice: true = a dot. */
  pcMin: boolean;
}

/**
 * Task-inbox executors that physically work on this PC (Roee, 06.12): the local model, the Antigravity app and Claude
 * Code, each a process of its own on the PC. Cloud and remote-provider runs (Gemini research and chats, OpenCode Go,
 * GhostCLI, the Gemini code key, Claude's cloud helpers) are left out: they act from elsewhere, so the overlay does not
 * count them (the Tasks tab still shows them).
 */
export const PC_EXECUTORS: ReadonlySet<string> = new Set(["local", "antigravity", "claude"]);

/**
 * Whether a task-inbox run counts as an agent working on this PC (see {@link PC_EXECUTORS}).
 *
 * @param runBy - The task's executor id (`runBy`).
 */
export function runsOnPc(runBy: string | undefined): boolean {
  return !!runBy && PC_EXECUTORS.has(runBy);
}

/** Rows shown at most. */
export const OVERLAY_MAX_ROWS = 3;
/** A title's length in the overlay. */
export const OVERLAY_TITLE_MAX = 38;

/**
 * "m:ss" or "h:mm:ss" for a time span.
 *
 * @param ms - The span in milliseconds (negative counts as 0).
 */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** A title on one line, cut with an ellipsis. */
function cut(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/**
 * Turns the PC's frame into what the overlay draws: the oldest runs first (stable while others come and go), at most
 * {@link OVERLAY_MAX_ROWS} rows and a "+N" for the rest. Hidden when the setting is off or nothing runs.
 *
 * @param f - The frame (absent: an older PC; nothing shown).
 * @param now - The time (ms).
 */
export function agentOverlayView(f: AgentOverlayFrame | undefined, now: number): AgentOverlayView {
  const runs = [...(f?.runs ?? [])].sort((a, b) => a.startedAt - b.startedAt);
  const rows: OverlayRow[] = runs.slice(0, OVERLAY_MAX_ROWS).map((r) => ({
    kind: r.kind,
    id: r.id,
    title: cut(r.title, OVERLAY_TITLE_MAX) || (r.kind === "computer" ? "שליטה במחשב" : r.kind === "selfwork" ? "עבודה עצמית" : "משימה"),
    executor: cut(r.executor, 24),
    elapsed: elapsedText(now - r.startedAt),
    ...(r.display ? { display: r.display } : {}),
    ...(r.waiting ? { waiting: true } : {}),
    ...(r.phase && r.phase !== "idle" ? { phase: r.phase } : {}),
  }));
  const visible = !!f?.enabled && runs.length > 0;
  const n = runs.length;
  const waitIds = runs.filter((r) => r.waiting).map((r) => `${r.kind}:${r.id}`).sort();
  return {
    visible,
    rows: visible ? rows : [],
    more: visible ? Math.max(0, n - rows.length) : 0,
    headHe: n === 1 ? "סוכן פועל על המחשב" : `${n} סוכנים פועלים על המחשב`,
    headEn: n === 1 ? "An agent is working on this PC" : `${n} agents are working on this PC`,
    ...(rows[0]?.display ? { display: rows[0].display } : {}),
    canPause: visible,
    waitingKey: visible ? waitIds.join(",") : "",
    waiting: visible ? waitIds.length : 0,
    autoMinSec: Math.max(0, Math.min(3600, Math.floor(f?.autoMinSec ?? 0) || 0)),
    pcMin: !!f?.pcMin,
  };
}

/** What decides how big the overlay shows ({@link overlayMode}). */
export interface OverlayModeInput {
  /** The size the person chose (remembered). */
  saved: OverlayMode;
  /** A window or sheet is open over the app (the phone bar then stays out of its way). */
  windowOpen: boolean;
  /** How many runs wait for the person and were not yet seen (the caller drops the ones the person dismissed). */
  waiting: number;
  /** Milliseconds since the overlay last changed or the person last touched it. */
  idleMs: number;
  /** Auto-shrink delay in seconds (0 = off). */
  autoSec: number;
  /** The mouse is near the overlay (PC window only): a dot opens as the card for as long as it stays near. */
  peek?: boolean;
}

/**
 * The size the overlay shows now. A waiting approval opens the card by itself (also from a dot) unless a window is open
 * (then the thin row, which still shows it); the mouse near it (`peek`) opens it the same way; a saved dot stays a dot; after `autoSec` of quiet the card or row becomes
 * a dot; an open window shrinks the card to the row; otherwise the saved choice.
 *
 * @param o - The inputs.
 */
export function overlayMode(o: OverlayModeInput): OverlayMode {
  if (o.waiting > 0) return o.windowOpen ? "row" : "full";
  if (o.peek) return o.windowOpen ? "row" : "full";
  if (o.saved === "dot") return "dot";
  if (o.autoSec > 0 && o.idleMs >= o.autoSec * 1000) return "dot";
  if (o.windowOpen) return "row";
  return o.saved;
}

/**
 * Whether the mouse is near a window (inside its rectangle grown by `margin` on every side). The PC overlay uses it to
 * open the dot as the card while the mouse is close, and to shrink it again once the mouse leaves.
 *
 * @param cursor - The mouse position in screen pixels.
 * @param rect - The window's bounds in screen pixels.
 * @param margin - How far outside the window still counts as near (pixels).
 */
export function cursorNear(cursor: { x: number; y: number }, rect: { x: number; y: number; width: number; height: number }, margin: number): boolean {
  return cursor.x >= rect.x - margin && cursor.x <= rect.x + rect.width + margin && cursor.y >= rect.y - margin && cursor.y <= rect.y + rect.height + margin;
}

/**
 * A key that changes only when what the overlay shows changes (seconds of elapsed time excluded, since the window
 * repaints them on its own timer): the window reloads its page only when this changes.
 *
 * @param v - The view.
 * @param mode - The size shown (a new size reloads the page).
 */
export function overlayKey(v: AgentOverlayView, mode: OverlayMode = "full"): string {
  return v.visible ? `${mode}|${v.more}|${v.waitingKey}|${v.rows.map((r) => `${r.kind}:${r.id}:${r.title}:${r.executor}`).join("|")}` : "";
}

/** The scheme of the page's buttons (`kesher-ao://stop/<kind>/<id>`, `kesher-ao://pause`). */
export const AGENT_OVERLAY_SCHEME = "kesher-ao:";

/** Escapes text for the page. */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * The overlay window's page for a view (fixed markup; every text is escaped, the buttons are `kesher-ao:` links the
 * window catches). See apps/desktop/src/agent-overlay.ts.
 *
 * @param v - The view model (visible).
 * @param mode - "dot" draws a small round button with the count (a click opens the card); anything else the card, with a
 *   "Minimize" link.
 */
export function agentOverlayHtml(v: AgentOverlayView, mode: OverlayMode = "full"): string {
  const n = v.rows.length + v.more;
  if (mode === "dot") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;font:13px system-ui,sans-serif;user-select:none;overflow:hidden}
a{box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:5px;width:100%;height:100%;border-radius:22px;background:rgba(24,26,32,.92);border:1px solid rgba(255,255,255,.2);color:#fff;text-decoration:none;font-weight:700}
i{width:9px;height:9px;border-radius:50%;background:#4ade80;display:block}</style></head>
<body><a href="${AGENT_OVERLAY_SCHEME}//max" title="${esc(v.headHe)} · ${esc(v.headEn)}"><i></i><bdi>${n}</bdi></a></body></html>`;
  }
  const rows = v.rows
    .map(
      (r, i) =>
        `<div class="r"><span class="d"></span><span class="t"><bdi>${esc(r.title)}</bdi><small><bdi>${esc(r.executor)}</bdi> · <span id="e${i}">${esc(r.elapsed)}</span></small></span><a href="${AGENT_OVERLAY_SCHEME}//stop/${r.kind}/${encodeURIComponent(r.id)}">עצור · Stop</a></div>`,
    )
    .join("");
  const more = v.more ? `<div class="m">+${v.more}</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;font:12px system-ui,sans-serif;user-select:none;color:#fff}
.p{box-sizing:border-box;margin:0;padding:6px 8px;border-radius:14px;background:rgba(24,26,32,.92);border:1px solid rgba(255,255,255,.15)}
.h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px 4px;font-weight:600}
.r{display:flex;align-items:center;gap:8px;height:34px}.d{width:8px;height:8px;border-radius:50%;background:#4ade80;flex:none}
.t{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.t small{opacity:.7}
a{color:#fff;background:#b3261e;border-radius:12px;padding:4px 10px;text-decoration:none;font-weight:600;white-space:nowrap}a.pa,a.mn{background:#444}.hb{display:flex;gap:6px;flex:none}
.m{opacity:.7;padding:0 4px}</style></head>
<body><div class="p"><div class="h"><span><bdi>${esc(v.headHe)}</bdi></span><span class="hb"><a class="pa" href="${AGENT_OVERLAY_SCHEME}//pause">השהה הכול · Pause all</a><a class="mn" href="${AGENT_OVERLAY_SCHEME}//min" title="הקטן · Minimize">&#8211;</a></span></div>${rows}${more}</div></body></html>`;
}
