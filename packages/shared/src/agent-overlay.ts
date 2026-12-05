/**
 * The "agents are acting on this PC" overlay (0a autonomy, visible overlay), as one pure module: a frame (what the PC
 * says runs now) in, a view model out. The PC's always-on-top window (apps/desktop/src/agent-overlay.ts) and the
 * phone/remote app's slim top bar (apps/web/src/AgentOverlayBar.tsx) both draw this same view, so they never disagree.
 * No I/O, no timers: the caller passes the time.
 *
 * Not the same as packages/core/src/overlay-state.ts, which is the cursor/caption overlay of one computer-control task.
 */

/** What is acting: self-work, a task-inbox run, or a computer-control task. */
export type OverlayRunKind = "selfwork" | "task" | "computer";

/** How one run goes, as the chip reads it: working, waiting for Roee, or failed just now. */
export type OverlayRunState = "running" | "waiting" | "failed";

/** Where the overlay appears on the PC (the setting): a window (default), the small chip, or only the tray menu. */
export type OverlayMode = "window" | "chip" | "tray";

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
  /** How it goes (the chip's color and the row's dot): working, waiting for Roee, or failed just now. */
  state?: OverlayRunState;
}

/** What `/api/agent-overlay` returns. */
export interface AgentOverlayFrame {
  /** Settings: the overlay is on (default). */
  enabled: boolean;
  /** How the PC shows it (the setting): window (default), chip, or only the tray menu. */
  mode?: OverlayMode;
  /** Everything runs is paused (the inbox is paused and self-work stopped) and nothing runs now. */
  paused: boolean;
  runs: OverlayRunFrame[];
}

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
  /** How it goes, when not plainly working: waiting for Roee, or failed just now (the dot's color). */
  state?: OverlayRunState;
}

/** The small round chip the window shrinks to (minimize): how many agents act and its calm color. */
export interface OverlayChip {
  /** How many agents act now (all the runs, not only the rows). */
  count: number;
  /** "ok" while every run works, "wait" while one waits for Roee, "fail" only when one failed. */
  tone: "ok" | "wait" | "fail";
  /** The chip's background color for its tone. */
  color: string;
}

/** The chip's calm colors: green while all is fine, amber while something waits, red only on a failure. */
export const CHIP_COLORS: Record<OverlayChip["tone"], string> = { ok: "#2f9e44", wait: "#f0a020", fail: "#d64545" };

/** The overlay's view model. */
export interface AgentOverlayView {
  /** Whether to show anything: on, and something runs. */
  visible: boolean;
  /** How the PC shows it (the setting): window (default), chip, or only the tray menu. */
  mode: OverlayMode;
  /** The chip this view shrinks to (its count is all the runs). */
  chip: OverlayChip;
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
 * The chip of what runs now: how many agents act (all the runs) and its color — green while everything runs fine,
 * amber while something waits for Roee, red only when something failed (never red while all is well).
 *
 * @param f - What the PC says runs now (absent: nothing acts; an empty green chip).
 * @returns The chip's count, tone and color.
 */
export function overlayChip(f: AgentOverlayFrame | undefined): OverlayChip {
  const runs = f?.runs ?? [];
  const tone: OverlayChip["tone"] = runs.some((r) => r.state === "failed")
    ? "fail"
    : runs.some((r) => r.state === "waiting")
      ? "wait"
      : "ok";
  return { count: runs.length, tone, color: CHIP_COLORS[tone] };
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
    ...(r.state && r.state !== "running" ? { state: r.state } : {}),
  }));
  const visible = !!f?.enabled && runs.length > 0;
  const n = runs.length;
  return {
    visible,
    mode: f?.mode === "chip" || f?.mode === "tray" ? f.mode : "window",
    chip: overlayChip(f),
    rows: visible ? rows : [],
    more: visible ? Math.max(0, n - rows.length) : 0,
    headHe: n === 1 ? "סוכן פועל על המחשב" : `${n} סוכנים פועלים על המחשב`,
    headEn: n === 1 ? "An agent is working on this PC" : `${n} agents are working on this PC`,
    ...(rows[0]?.display ? { display: rows[0].display } : {}),
    canPause: visible,
  };
}

/**
 * A key that changes only when what the overlay shows changes (seconds of elapsed time excluded, since the window
 * repaints them on its own timer): the window reloads its page only when this changes.
 *
 * @param v - The view.
 */
export function overlayKey(v: AgentOverlayView): string {
  return v.visible
    ? `${v.mode}|${v.chip.tone}|${v.chip.count}|${v.more}|${v.rows.map((r) => `${r.kind}:${r.id}:${r.title}:${r.executor}:${r.state ?? ""}`).join("|")}`
    : "";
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
 */
export function agentOverlayHtml(v: AgentOverlayView): string {
  const rows = v.rows
    .map(
      (r, i) =>
        `<div class="r"><span class="d${r.state === "waiting" ? " w" : r.state === "failed" ? " f" : ""}"></span><span class="t"><bdi>${esc(r.title)}</bdi><small><bdi>${esc(r.executor)}</bdi> · <span id="e${i}">${esc(r.elapsed)}</span></small></span><a href="${AGENT_OVERLAY_SCHEME}//stop/${r.kind}/${encodeURIComponent(r.id)}">עצור · Stop</a></div>`,
    )
    .join("");
  const more = v.more ? `<div class="m">+${v.more}</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;font:12px system-ui,sans-serif;user-select:none;color:#fff}
.p{box-sizing:border-box;margin:0;padding:6px 8px;border-radius:14px;background:rgba(24,26,32,.92);border:1px solid rgba(255,255,255,.15)}
.h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px 4px;font-weight:600}
.r{display:flex;align-items:center;gap:8px;height:34px}.d{width:8px;height:8px;border-radius:50%;background:#4ade80;flex:none}
.d.w{background:#f0a020}.d.f{background:#d64545}
.t{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.t small{opacity:.7}
a{color:#fff;background:#b3261e;border-radius:12px;padding:4px 10px;text-decoration:none;font-weight:600;white-space:nowrap}a.pa,a.mn{background:#444}
.bt{display:flex;gap:6px;align-items:center}
.m{opacity:.7;padding:0 4px}</style></head>
<body><div class="p"><div class="h"><span><bdi>${esc(v.headHe)}</bdi></span><span class="bt"><a class="mn" href="${AGENT_OVERLAY_SCHEME}//minimize" title="הקטן לצ׳יפ · Minimize">—</a><a class="pa" href="${AGENT_OVERLAY_SCHEME}//pause">השהה הכול · Pause all</a></span></div>${rows}${more}</div></body></html>`;
}
