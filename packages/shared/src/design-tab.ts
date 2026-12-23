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

/** Mentions of the Designs tab (not a request to draw a screen). */
const TAB_MENTION = /\bdesigns? tab\b|לשונית (?:ה)?עיצובים|טאב (?:ה)?עיצובים|"?🎨 ?עיצובים"?/gi;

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
  // A mention of the Designs tab itself (a code task about the tab) says nothing about drawing a board.
  const text = `${t.title ?? ""}\n${t.goal ?? ""}`.replace(TAB_MENTION, " ");
  return DESIGN_WORDS.test(text);
}

/**
 * A design proposal's state: `folder` = written to the publish folder for Claude to read (`folder` on the proposal); `closed` = put away without a decision on the design; `published` = an accepted design whose
 * boards went into the design doc (the time, doc and version are on the proposal's `published`); `superseded` = a newer
 * proposal for the same screen and task arrived (or was approved instead): kept for the old-vs-new view, never deleted.
 */
export type DesignProposalState = "new" | "accepted" | "rejected" | "changes" | "closed" | "published" | "folder" | "superseded";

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

/** What the tab's buttons do: "אשר לפרסום" / "החזר עם הערה" / "סגור" / "סמן כפורסם", "דחה" (the canvas), and taking a decision back. */
export type DesignProposalAction = "approve" | "reject" | "return" | "close" | "reopen" | "publish";

/**
 * The proposal state flow. Approve and close need a proposal that waits (new, or sent back); a return needs a note;
 * an approved one can be sent back or closed before the publish; a closed or rejected one can be reopened; only an
 * approved (or already published: a repeat changes nothing) one can be marked published. Reject (the canvas) is allowed
 * where close is, except on a published design (send that back with a note instead).
 *
 * @param from - The current state.
 * @param action - The tapped button.
 * @param note - The note (required for "return").
 * @returns The next state, or an error text (Hebrew) when the action is not allowed.
 */
export function nextProposalState(from: DesignProposalState, action: DesignProposalAction, note = ""): { state: DesignProposalState } | { error: string } {
  if (from === "superseded") return { error: "זו גרסה ישנה: החליטו על החדשה." };
  if (action === "publish") return from === "accepted" || from === "published" || from === "folder" ? { state: "published" } : { error: "אפשר לסמן כפורסם רק עיצוב מאושר." };
  if (action === "reopen") return from === "closed" || from === "rejected" ? { state: "new" } : { error: "אפשר לפתוח מחדש רק עיצוב סגור או נדחה." };
  if (action === "return") return note.trim() ? { state: "changes" } : { error: "כתבו מה לשנות." };
  if (from === "closed" || from === "rejected") return { error: "העיצוב סגור: פתחו מחדש קודם." };
  if (action === "close") return { state: "closed" };
  if (from === "published" || from === "folder") return { error: "העיצוב כבר פורסם." };
  if (action === "reject") return { state: "rejected" };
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
  superseded: ["גרסה ישנה", "Older version", ""],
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
export function designTabCount(tasks: ReadonlyArray<{ kind?: string; status: string }>, proposals: ReadonlyArray<{ state: DesignProposalState } & Partial<DupKeyFields>>): number {
  const ended = ["done", "partial", "failed", "declined", "skipped"];
  return tasks.filter((t) => t.kind === "design" && !ended.includes(t.status)).length + designKeyCounts(proposals).waiting;
}

/** The proposal fields the duplicate key reads (design-proposals.ts `DesignProposal`). */
export interface DupKeyFields {
  id: string;
  /** Pages sent in one call (a design and its variants) share a group. */
  group: string;
  title: string;
  screen: string;
  /** The design task it answers, or `rev-<proposal>` for a redo of a proposal sent back with a note. */
  taskId?: string;
}

/** States of an approved design (approved, in the design doc, or written to the publish folder). */
export function isApprovedState(state: DesignProposalState): boolean {
  return state === "accepted" || state === "published" || state === "folder";
}

/** Text for a key: letters and digits only, lower case (so "HealthPage", "Health page" and "health-page" match). A missing text (a proposal sent without it) is empty. */
function keyText(s: string | undefined): string {
  return (typeof s === "string" ? s : "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const TITLE_ID = /^\W*KesherAI-D#[\w-]{1,64}\s*[:\-–—]?\s*/i;

/**
 * A proposal's own duplicate key: the same screen for the same task is the same design, whenever it arrives and however
 * many variants it has. Without a task id: the screen and the title (without its `KesherAI-D#<id>` prefix). The arrival
 * time, the group and the variant are not part of it (a group's variants share the key).
 *
 * @param p - The proposal's screen, title and task id.
 * @returns The key (`t:<task>|s:<screen>` or `s:<screen>|n:<title>`). A redo (`rev-…` task id) gets its own key here;
 *   {@link dupKeys} gives it the key of the proposal it redoes.
 */
export function proposalDupKey(p: Pick<DupKeyFields, "screen" | "title" | "taskId">): string {
  const screen = keyText(p.screen);
  const task = typeof p.taskId === "string" ? p.taskId.trim() : "";
  return task ? `t:${task}|s:${screen}` : `s:${screen}|n:${keyText((p.title ?? "").replace(TITLE_ID, ""))}`;
}

/**
 * Every proposal's duplicate key. A redo of a proposal sent back with a note (`rev-<proposal>`) shares the key of the
 * proposal it redoes (followed through redo chains); when that one is gone it keeps its own key.
 *
 * @param list - The proposals.
 * @returns The key of each proposal by id.
 */
export function dupKeys(list: ReadonlyArray<Pick<DupKeyFields, "id" | "screen" | "title" | "taskId">>): Map<string, string> {
  const byId = new Map(list.map((p) => [p.id, p] as const));
  const out = new Map<string, string>();
  const keyOf = (p: Pick<DupKeyFields, "id" | "screen" | "title" | "taskId">, seen: Set<string>): string => {
    const done = out.get(p.id);
    if (done) return done;
    const orig = typeof p.taskId === "string" && p.taskId.startsWith("rev-") ? byId.get(p.taskId.slice(4)) : undefined;
    seen.add(p.id);
    const k = orig && !seen.has(orig.id) ? keyOf(orig, seen) : proposalDupKey(p);
    out.set(p.id, k);
    return k;
  };
  for (const p of list) keyOf(p, new Set());
  return out;
}

/** What {@link resolveDuplicates} changes on one proposal. */
export interface DupChange {
  id: string;
  /** Set to `superseded` (the state it had goes into `was`). */
  supersede?: { by: string; was: DesignProposalState };
  /** The approved proposal this newer one would replace (an "update of an approved design"); null clears it. */
  updateOf?: string | null;
}

/** The proposal fields {@link resolveDuplicates} reads. */
export type DupResolveFields = DupKeyFields & { state: DesignProposalState; receivedAt: string; updateOf?: string; keep?: boolean };

/**
 * The duplicate rules, for the one-time pass over old proposals and for each new arrival (idempotent: a second run on
 * its own result changes nothing). Per key, the newest group (its pages: the design and its variants) is the one to
 * decide on. The newest group that holds an approved page keeps its approved pages (the newest approved design wins);
 * when that group is older than the newest one, the newest group's undecided pages point to it as an update of the
 * approved design. Every other page is superseded, except those kept with "keep both" (`keep`).
 *
 * @param list - The proposals (any order).
 * @returns The changes to save (empty when nothing changes).
 */
export function resolveDuplicates(list: readonly DupResolveFields[]): DupChange[] {
  const keys = dupKeys(list);
  const byKey = new Map<string, DupResolveFields[]>();
  for (const p of list) byKey.set(keys.get(p.id)!, [...(byKey.get(keys.get(p.id)!) ?? []), p]);
  const changes: DupChange[] = [];
  for (const group of byKey.values()) {
    // A group's time is its newest page's (the pages of one call arrive together).
    const groupAt = new Map<string, string>();
    for (const p of group) if ((groupAt.get(p.group) ?? "") < p.receivedAt) groupAt.set(p.group, p.receivedAt);
    const order = [...groupAt.keys()].sort((a, b) => groupAt.get(b)!.localeCompare(groupAt.get(a)!) || b.localeCompare(a));
    const head = order[0]!;
    const approvedGroup = order.find((g) => group.some((p) => p.group === g && isApprovedState(p.state)));
    const approved = approvedGroup ? group.filter((p) => p.group === approvedGroup && isApprovedState(p.state)).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id))[0] : undefined;
    const headPages = group.filter((p) => p.group === head && p.state !== "superseded");
    const by = headPages.find((p) => isApprovedState(p.state))?.id ?? [...headPages].sort((a, b) => a.id.localeCompare(b.id))[0]?.id ?? approved?.id ?? "";
    for (const p of group) {
      if (p.state === "superseded" || p.group === head || p.keep) continue;
      if (p.group === approvedGroup && isApprovedState(p.state)) continue;
      changes.push({ id: p.id, supersede: { by, was: p.state } });
    }
    for (const p of headPages) {
      const want = approved && approvedGroup !== head && (p.state === "new" || p.state === "changes") ? approved.id : undefined;
      if ((p.updateOf ?? undefined) !== want) changes.push({ id: p.id, updateOf: want ?? null });
    }
  }
  return changes;
}

/** One card of the Designs tab: the pages to decide on and the older arrivals of the same key, folded. */
export interface DupCard<P> {
  key: string;
  /** The newest group's pages that are not superseded (the design and its variants). */
  current: P[];
  /** Older pages of the key that still stand (an approved design a newer one would update, or one kept with "keep both"). */
  standing: P[];
  /** The superseded pages of the key, newest first (folded on the card). */
  older: P[];
  /** How many times this design arrived (its groups): the "×3" chip. */
  arrivals: number;
}

/**
 * The tab's cards: one per duplicate key, the newest design first.
 *
 * @param list - The proposals.
 * @returns The cards; a key whose pages are all superseded shows its newest group as current.
 */
export function dupCards<P extends DupKeyFields & { state: DesignProposalState; receivedAt: string }>(list: readonly P[]): Array<DupCard<P>> {
  const keys = dupKeys(list);
  const newest = (a: P, b: P) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id);
  const byKey = new Map<string, P[]>();
  for (const p of [...list].sort(newest)) byKey.set(keys.get(p.id)!, [...(byKey.get(keys.get(p.id)!) ?? []), p]);
  return [...byKey.entries()].map(([key, pages]) => {
    const head = (pages.find((p) => p.state !== "superseded") ?? pages[0]!).group;
    const live = pages.some((p) => p.group === head && p.state !== "superseded");
    const current = pages.filter((p) => p.group === head && (!live || p.state !== "superseded"));
    const rest = pages.filter((p) => !current.includes(p));
    return { key, current, standing: rest.filter((p) => p.state !== "superseded"), older: rest.filter((p) => p.state === "superseded"), arrivals: new Set(pages.map((p) => p.group)).size };
  });
}

/**
 * The tab's counters, by key (a design that arrived three times counts once): waiting for a decision, approved and
 * waiting to publish, published. Superseded proposals are not counted.
 *
 * @param list - The proposals (without the key fields each proposal counts on its own).
 */
export function designKeyCounts(list: ReadonlyArray<{ state: DesignProposalState } & Partial<DupKeyFields>>): { waiting: number; publish: number; published: number } {
  const full = list.every((p) => p.id && p.screen !== undefined && p.title !== undefined);
  const keys = full ? dupKeys(list as ReadonlyArray<DupKeyFields>) : undefined;
  const sets = { waiting: new Set<string>(), publish: new Set<string>(), published: new Set<string>() };
  list.forEach((p, i) => {
    const b = designBucket(p.state);
    if (b !== "ended") sets[b].add(keys?.get(p.id!) ?? `#${i}`);
  });
  return { waiting: sets.waiting.size, publish: sets.publish.size, published: sets.published.size };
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
    "Hebrew and English, 390 px phone and the in-chat view; every board title is at most 160 characters. Style: like Gemini's approved boards (read docs/DESIGN_RULES.md and copy docs/design-prompts/ boards; use tokens only). Claude only reviews and publishes.",
  ].join("\n");
}

/**
 * What "+ Task" tells after an add: a design task for a screen that already has an open one is joined to it (the answer has
 * `existing: true`), so the line names that task instead of saying a new one was made.
 *
 * @param r - The add route's answer (the task, `existing` when it joined one).
 * @param he - Whether to write Hebrew.
 * @returns One short line for the toast.
 */
export function taskAddedText(r: { id?: unknown; existing?: unknown } | undefined, he: boolean): string {
  const id = typeof r?.id === "string" ? r.id.replace(/[^\w.#-]/g, "").slice(0, 40) : "";
  if (r?.existing === true && id) return he ? `צורף למשימה הקיימת ${id}` : `Joined ${id}`;
  return id ? (he ? `נוסף: ${id}` : `Added ${id}`) : he ? "נוסף" : "Added";
}

/**
 * The accessible name of a proposal's thumbnail button: it opens the proposal.
 *
 * @param title - The proposal's title.
 * @param he - Whether to write Hebrew.
 */
export function proposalOpenLabel(title: string | undefined, he: boolean): string {
  const t = (title ?? "").trim();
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
