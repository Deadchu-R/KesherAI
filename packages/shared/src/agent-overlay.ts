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

/** How the PC shows the overlay (Settings › Task inbox): the corner window, the small chip, or only the tray menu. */
export type AgentOverlayMode = "window" | "chip" | "tray";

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
}

/** What `/api/agent-overlay` returns. */
export interface AgentOverlayFrame {
  /** Settings: the overlay is on (default). */
  enabled: boolean;
  /** Everything runs is paused (the inbox is paused and self-work stopped) and nothing runs now. */
  paused: boolean;
  /** How the PC shows it: window (default), the small chip after minimize, or only the tray menu. Missing = window. */
  mode?: AgentOverlayMode;
  /** Things waiting for Roee right now (an approval, an answer): the chip turns amber. */
  waiting?: number;
  /** Failures in the last quarter hour: the chip turns red (calm colors otherwise). */
  failed?: number;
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
}

/** The overlay's view model. */
export interface AgentOverlayView {
  /** Whether to show anything: on, and something runs. */
  visible: boolean;
  /** The setting (on): the tray's agents section appears only while it is on. */
  enabled: boolean;
  /** How the PC shows it right now: window, the chip after minimize, or only the tray menu. */
  mode: AgentOverlayMode;
  /** Things waiting for Roee right now: the chip turns amber. */
  waiting: number;
  /** Failures in the last quarter hour: the chip turns red. */
  failed: number;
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
  /** Everything is paused (the inbox is paused and self-work stopped): the tray offers "Resume agents". */
  paused: boolean;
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
  }));
  const visible = !!f?.enabled && runs.length > 0;
  const n = runs.length;
  return {
    visible,
    enabled: !!f?.enabled,
    mode: f?.mode ?? "window",
    waiting: f?.waiting ?? 0,
    failed: f?.failed ?? 0,
    rows: visible ? rows : [],
    more: visible ? Math.max(0, n - rows.length) : 0,
    headHe: n === 1 ? "סוכן פועל על המחשב" : `${n} סוכנים פועלים על המחשב`,
    headEn: n === 1 ? "An agent is working on this PC" : `${n} agents are working on this PC`,
    ...(rows[0]?.display ? { display: rows[0].display } : {}),
    canPause: visible,
    paused: !!f?.paused,
    };
}

/**
 * A key that changes only when what the overlay shows changes (seconds of elapsed time excluded, since the window
 * repaints them on its own timer): the window reloads its page only when this changes.
 *
 * @param v - The view.
 */
export function overlayKey(v: AgentOverlayView): string {
  return v.visible ? `${v.more}|${v.rows.map((r) => `${r.kind}:${r.id}:${r.title}:${r.executor}`).join("|")}` : "";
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
a{color:#fff;background:#b3261e;border-radius:12px;padding:4px 10px;text-decoration:none;font-weight:600;white-space:nowrap}a.pa{background:#444}a.mn{background:#444;opacity:.7;padding:4px 9px}
.m{opacity:.7;padding:0 4px}</style></head>
<body><div class="p"><div class="h"><a class="mn" href="${AGENT_OVERLAY_SCHEME}//min" title="הצמצם לשבב" aria-label="הצמצם לשבב">—</a><span><bdi>${esc(v.headHe)}</bdi></span><a class="pa" href="${AGENT_OVERLAY_SCHEME}//pause">השהה הכול · Pause all</a></div>${rows}${more}</div></body></html>`;
}

/** The chip's colors: calm green while everything runs, amber when something waits for Roee, red only on a failure. */
export type AgentChipTone = "ok" | "wait" | "fail";

/** What the small round chip shows: how many agents run, its color and its title. */
export interface AgentChipView {
  /** How many agents run (the chip's number). */
  count: number;
  tone: AgentChipTone;
  he: string;
  en: string;
}

/**
 * The minimized overlay (0a): the count of running agents and the chip's color — green while everything is fine,
 * amber when something waits for Roee, red only when something failed (never red just because something runs).
 *
 * @param v - The view model (from {@link agentOverlayView}).
 */
export function agentChipView(v: AgentOverlayView): AgentChipView {
  const count = v.rows.length + v.more;
  const tone: AgentChipTone = v.failed > 0 ? "fail" : v.waiting > 0 ? "wait" : "ok";
  const running = count === 1 ? "סוכן אחד פועל" : `${count} סוכנים פועלים`;
  const en = count === 1 ? "1 agent running" : `${count} agents running`;
  return {
    count,
    tone,
    he: tone === "fail" ? `${running} · נפל` : tone === "wait" ? `${running} · מחכים לך` : running,
    en: tone === "fail" ? `${en} · failed` : tone === "wait" ? `${en} · waiting for you` : en,
  };
}

/**
 * The chip's page (the PC's window when the overlay is minimized): one round button with the count and the tone's
 * color; clicking it restores the window. Same fixed data: URL and escaping rules as {@link agentOverlayHtml}.
 *
 * @param c - What the chip shows (from {@link agentChipView}).
 */
export function agentChipHtml(c: AgentChipView): string {
  const bg = c.tone === "fail" ? "#b3261e" : c.tone === "wait" ? "#a86a00" : "#2e7d32";
  const label = esc(c.he);
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;font:12px system-ui,sans-serif;user-select:none}body{display:flex;align-items:center;justify-content:center;width:100vw;height:100vh}a{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;background:${bg};color:#fff;font-size:15px;font-weight:700;text-decoration:none;box-sizing:border-box}</style></head>
<body><a href="${AGENT_OVERLAY_SCHEME}//restore" title="${label}" aria-label="${label}">${c.count}</a></body></html>`;
}

/** One line of the tray menu's "Running now" section (0a). */
export interface AgentTrayRun {
  kind: OverlayRunKind;
  id: string;
  /** The tray item's label: short Hebrew title · executor · elapsed. */
  label: string;
}

/** How many agents the tray menu lists before "+N" (a menu is a list, not a page). */
export const AGENT_TRAY_MAX = 6;

/** The tray menu's agents section (system tray right-click), as a pure model. */
export interface AgentTrayMenu {
  /** Whether the section appears at all: the overlay is on, and something runs or the inbox is paused. */
  visible: boolean;
  /** One item per running agent, at most {@link AGENT_TRAY_MAX} with {@link more} after. */
  runs: AgentTrayRun[];
  /** Runs past the rows shown ("+N"). */
  more: number;
  /** True while paused: the menu offers "Resume agents" instead of "Pause all agents". */
  paused: boolean;
  /** "hide" while the window is on screen (the menu offers "Hide agents window"), "show" otherwise. */
  showHide: "show" | "hide";
}

/**
 * The tray menu's "Running now" section: one item per running agent (short Hebrew title · executor · elapsed, each
 * with a Stop submenu built by the caller), then Pause/Resume and Show/Hide the agents window. Pure: the caller
 * passes the frame and the time, so the desktop and the tests read the same model.
 *
 * @param f - The frame (`/api/agent-overlay`).
 * @param now - The time (ms).
 */
export function agentTrayMenu(f: AgentOverlayFrame | undefined, now: number): AgentTrayMenu {
  const runs = [...(f?.runs ?? [])].sort((a, b) => a.startedAt - b.startedAt);
  const shown = runs.slice(0, AGENT_TRAY_MAX);
  const fallback = (kind: OverlayRunKind) => (kind === "computer" ? "שליטה במחשב" : kind === "selfwork" ? "עבודה עצמית" : "משימה");
  return {
    visible: !!f?.enabled && (runs.length > 0 || !!f.paused),
    runs: shown.map((r) => ({ kind: r.kind, id: r.id, label: `${cut(r.title, OVERLAY_TITLE_MAX) || fallback(r.kind)} · ${r.executor} · ${elapsedText(now - r.startedAt)}` })),
    more: Math.max(0, runs.length - shown.length),
    paused: !!f.paused,
    showHide: (f?.mode ?? "window") === "window" ? "hide" : "show",
  };
}
