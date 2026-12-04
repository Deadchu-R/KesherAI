/**
 * The task inbox's "🎨 עיצובים" tab (apps/web/src/pages/DesignsTab.tsx): the pure rules behind it. Design-doc boards are
 * designed by other models (PC agents, Gemini, any provider); Claude only reviews and publishes (Roee, 29.11). So the tab
 * lists the design tasks, the proposals that arrived and the approved ones waiting for the nightly publish.
 */

/** The public index of every screen's design board. */
export const DESIGN_INDEX_URL = "https://deadchu-r.github.io/KesherAI/design/";

/** Where a design task's output lives (the boards' scenarios). */
export const DESIGN_TASK_PATH = "tools/design/scenarios/";

/** Words that make a task a design task (a board or a mockup), in Hebrew and English. */
const DESIGN_WORDS = /\bmock-?ups?\b|\bdesign[- ]?(?:board|doc)s?\b|\bscenario board\b|מוקאפ|לוח עיצוב|לוחות עיצוב|עיצוב מסך|עיצוב למסך|מסמך העיצוב/i;

/**
 * Whether a task is a design task: its output is a design-doc board (`tools/design/scenarios/…`) or a mockup. A task that
 * is allowed to change app code (`apps/`, `packages/`, `plugins/`) is a code task even when it mentions a board.
 *
 * @param t - The task's title, goal and allowed paths (any may be missing).
 * @returns True when the classifier marks it `design`.
 */
export function isDesignTask(t: { title?: string; goal?: string; allowedPaths?: readonly string[] }): boolean {
  const paths = (t.allowedPaths ?? []).map((p) => p.replace(/^\.\//, ""));
  if (paths.some((p) => /^(apps|packages|plugins)\//.test(p))) return false;
  if (paths.some((p) => p.startsWith("tools/design/"))) return true;
  return DESIGN_WORDS.test(`${t.title ?? ""}\n${t.goal ?? ""}`);
}

/**
 * A design proposal's state: `folder` = written to the publish folder for Claude to read (`folder` on the proposal); `closed` = put away without a decision on the design; `published` = an accepted design whose
 * boards went into the design doc (the time, doc and version are on the proposal's `published`).
 */
export type DesignProposalState = "new" | "accepted" | "rejected" | "changes" | "closed" | "published" | "folder";

/** Where and when an accepted proposal was written to the publish folder (state `folder`: "published to folder"). */
export interface DesignFolderRecord {
  /** The proposal's own folder: `<publishDir>/<id>` (or `<id>-2` after a name clash). */
  path: string;
  /** ISO time of the last write. */
  at: string;
}

/** Where and when an accepted proposal went into the design doc. */
export interface DesignPublished {
  /** ISO time it was marked published. */
  at: string;
  /** The design doc (its artifact slug or name), when known. */
  doc?: string;
  /** The doc's version id that holds the boards, when known. */
  version?: string;
}

/** What the tab's buttons do: "אשר לפרסום" / "החזר עם הערה" / "סגור" / "סמן כפורסם", and taking a decision back. */
export type DesignProposalAction = "approve" | "return" | "close" | "reopen" | "publish";

/**
 * The proposal state flow. Approve and close need a proposal that waits (new, or sent back); a return needs a note;
 * an approved one can be sent back or closed before the publish; a closed or rejected one can be reopened; only an
 * approved (or already published: a repeat changes nothing) one can be marked published.
 *
 * @param from - The current state.
 * @param action - The tapped button.
 * @param note - The note (required for "return").
 * @returns The next state, or an error text (Hebrew) when the action is not allowed.
 */
export function nextProposalState(from: DesignProposalState, action: DesignProposalAction, note = ""): { state: DesignProposalState } | { error: string } {
  if (action === "publish") return from === "accepted" || from === "published" || from === "folder" ? { state: "published" } : { error: "אפשר לסמן כפורסם רק עיצוב מאושר." };
  if (action === "reopen") return from === "closed" || from === "rejected" ? { state: "new" } : { error: "אפשר לפתוח מחדש רק עיצוב סגור או נדחה." };
  if (action === "return") return note.trim() ? { state: "changes" } : { error: "כתבו מה לשנות." };
  if (from === "closed" || from === "rejected") return { error: "העיצוב סגור: פתחו מחדש קודם." };
  if (action === "close") return { state: "closed" };
  if (from === "published" || from === "folder") return { error: "העיצוב כבר פורסם." };
  return from === "accepted" ? { error: "העיצוב כבר מאושר." } : { state: "accepted" };
}

/** The list a proposal belongs to on the tab. */
export type DesignBucket = "waiting" | "publish" | "published" | "ended";

/**
 * @param state - The proposal's state.
 * @returns `waiting` (needs a decision or a redo), `publish` (approved, waiting for the 21:00 / ~10:00 design-doc
 *   update), `published` (its boards are in the design doc) or `ended`.
 */
export function designBucket(state: DesignProposalState): DesignBucket {
  return state === "new" || state === "changes" ? "waiting" : state === "accepted" ? "publish" : state === "published" || state === "folder" ? "published" : "ended";
}

/** Each state's chip on a proposal card: Hebrew, English and its tone class (`good`, `warn` or none). */
export const PROPOSAL_STATE_WORDS: Record<DesignProposalState, [he: string, en: string, tone: string]> = {
  new: ["חדש", "New", ""],
  accepted: ["אושר · ממתין לפרסום", "Approved · waiting to publish", "good"],
  rejected: ["נדחה", "Rejected", ""],
  changes: ["צריך שינויים", "Needs changes", "warn"],
  closed: ["סגור", "Closed", ""],
  published: ["פורסם", "Published", "good"],
  folder: ["פורסם לתיקייה", "Published to folder", "good"],
};

/**
 * The line under a published proposal: when, and the doc and version it went into (each only when known).
 *
 * @param p - The proposal's `published` record.
 * @param he - Whether to write Hebrew.
 * @param when - Formats the ISO time for the viewer (defaults to the ISO date and time, no seconds).
 */
export function publishedLine(p: DesignPublished, he: boolean, when: (iso: string) => string = (iso) => iso.slice(0, 16).replace("T", " ")): string {
  const parts = [`${he ? "פורסם" : "Published"} ${when(p.at)}`];
  if (p.doc) parts.push(`${he ? "מסמך" : "doc"} ${p.doc}`);
  if (p.version) parts.push(`${he ? "גרסה" : "version"} ${p.version}`);
  return parts.join(" · ");
}

/**
 * The tab's count chip: design tasks still open plus proposals that need a decision.
 *
 * @param tasks - The inbox tasks (kind and status).
 * @param proposals - The proposals (state).
 */
export function designTabCount(tasks: ReadonlyArray<{ kind?: string; status: string }>, proposals: ReadonlyArray<{ state: DesignProposalState }>): number {
  const ended = ["done", "partial", "failed", "declined", "skipped"];
  return tasks.filter((t) => t.kind === "design" && !ended.includes(t.status)).length + proposals.filter((p) => designBucket(p.state) === "waiting").length;
}

/**
 * The goal text of a "עיצוב" task from its three fields (screen, what to change, reference boards).
 *
 * @param f - The form's fields.
 * @returns The task's goal, in English with the user's words as data.
 */
export function designTaskGoal(f: { screen: string; change: string; refs: string }): string {
  const refs = f.refs.split(/[\n,]+/).map((x) => x.replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean).slice(0, 12);
  return [
    `Design the screen "${f.screen.replace(/\s+/g, " ").replace(/"/g, "'").trim().slice(0, 120)}" as a design-doc board (a scenario under ${DESIGN_TASK_PATH}), in the style of the other boards.`,
    `What to change: ${f.change.trim()}`,
    ...(refs.length ? [`Reference boards: ${refs.join(", ")}`] : []),
    "Hebrew and English, 390 px phone and the in-chat view; every board title is at most 160 characters. Claude only reviews and publishes.",
  ].join("\n");
}

/**
 * The accessible name of a proposal's thumbnail button: it opens the proposal.
 *
 * @param title - The proposal's title.
 * @param he - Whether to write Hebrew.
 */
export function proposalOpenLabel(title: string, he: boolean): string {
  const t = title.trim();
  return he ? `פתח הצעה${t ? `: ${t}` : ""}` : `Open proposal${t ? `: ${t}` : ""}`;
}

/** The two preview widths of a proposal sheet. */
export type ProposalViewport = "phone" | "desktop";

/** Width of the phone and desktop previews, in CSS pixels. */
export const PROPOSAL_VIEWPORT_WIDTH: Record<ProposalViewport, number> = { phone: 390, desktop: 1280 };

/**
 * The viewport a proposal sheet opens with: phone on a narrow screen (up to 760 px, the pages' own breakpoint), desktop otherwise.
 *
 * @param screenWidth - The viewer's width in CSS pixels.
 */
export function defaultProposalViewport(screenWidth: number): ProposalViewport {
  return screenWidth <= 760 ? "phone" : "desktop";
}

/**
 * The scale that fits a preview of `frameWidth` px into `available` px (never above 1, never below 0.1; 1 when unknown).
 *
 * @param available - The width of the area that holds the preview.
 * @param frameWidth - The preview's own width (390 or 1280).
 */
export function proposalPreviewScale(available: number, frameWidth: number): number {
  if (!(available > 0) || !(frameWidth > 0)) return 1;
  return Math.min(1, Math.max(0.1, available / frameWidth));
}

/** The zoom range of the design preview (a multiple of the fit-to-width scale) and its step. */
export const PREVIEW_ZOOM = { min: 0.5, max: 4, step: 1.25 } as const;

/**
 * The next zoom of the design preview (Roee 04.12: full screen and zoom on the designs page).
 *
 * @param zoom - The current zoom (1 = fits the width).
 * @param dir - 1 to zoom in, -1 to zoom out, 0 to go back to fit.
 * @returns The new zoom, kept inside {@link PREVIEW_ZOOM} and rounded to two decimals.
 */
export function stepZoom(zoom: number, dir: -1 | 0 | 1): number {
  if (dir === 0 || !Number.isFinite(zoom) || zoom <= 0) return 1;
  const next = dir > 0 ? zoom * PREVIEW_ZOOM.step : zoom / PREVIEW_ZOOM.step;
  return Math.round(Math.min(PREVIEW_ZOOM.max, Math.max(PREVIEW_ZOOM.min, next)) * 100) / 100;
}
