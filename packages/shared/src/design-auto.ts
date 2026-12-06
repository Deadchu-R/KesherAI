/**
 * Design tasks made by themselves from screen changes (task inbox r-20261202-15; Roee: every new screen or change to a
 * screen goes into the design doc first). When an inbox task or a commit on `main` changes interface files under
 * `apps/web/src` (pages, components, CSS), the inbox opens one design task per changed screen, at most one per screen a
 * day, for a design agent that is not Claude (Antigravity, or a Gemini design agent through `kesher_next_design`).
 * Behind-the-scenes changes (tests, hooks, plain `.ts` logic, server code) open nothing.
 *
 * Pure and runtime-neutral: the PC's inbox runner (packages/core/src/inbox-runner.ts) calls it with the changed files.
 */
import { designTaskGoal } from "./design-tab.js";

/** Limits of the automatic design tasks. */
export const AUTO_DESIGN_LIMITS = {
  /** Screens one change opens tasks for; the rest go into one shared "several screens" task. */
  screensPerChange: 6,
  /** Changed files listed in one task's goal. */
  filesPerTask: 12,
  /** Characters of "what changed" (the task's title or the commit's subject) kept in the goal. */
  whatChars: 300,
  /** Days a dedupe key is kept (keys are per local day; older ones are dropped). */
  keepDays: 7,
} as const;

/** The screen key of the shared task that takes the screens over {@link AUTO_DESIGN_LIMITS.screensPerChange}. */
export const SEVERAL_SCREENS = "several-screens";

/** What kind of interface file changed. */
export type UiFileKind = "page" | "component" | "styles";

/** One changed interface file and the screen it belongs to. */
export interface UiFile {
  path: string;
  /** The screen's name as the design doc knows it (the file's name: `DesignsTab`, `styles.css`). */
  screen: string;
  kind: UiFileKind;
}

/**
 * App-wide files that are no screen of their own: the entry (`main`), the shell (`App`, `index`) and the shared style
 * sheets (`styles.css`, `a11y.css`, `container.css`...). A change there opens no design task (06.12: they sat in the
 * queue as "screens" next to the real ones). Compared after {@link designScreenKey}'s folding.
 */
const APP_WIDE = new Set(["main", "app", "index", "styles", "style", "a11y", "container", "theme", "tokens", "base", "reset", "global", "globals", "vars", "variables"]);

/**
 * Style sheets named apart from the screen they style (the file's base name in lower case → the screen). A sheet named
 * like its screen (`runs-page.css` for `RunsPage`) needs no entry: the key folding matches them already.
 */
const SHEET_SCREEN: Readonly<Record<string, string>> = {
  "gemini-batch": "CopyNextForGemini",
};

/**
 * The one key a screen has however it is written, so a screen gets one open design task: `HealthPage`, `health page`,
 * `Health`, `health-page.css` and `apps/web/src/pages/HealthPage.tsx` are all `health`. The file extension and folders
 * are dropped, case, spaces and punctuation are ignored, a trailing "page" is dropped, and a style sheet named apart from
 * its screen is mapped to it ({@link SHEET_SCREEN}).
 *
 * @param screen - A screen's name, a file name or a path.
 * @returns The key, or "" for an app-wide file that is no screen (`main`, `App`, `styles.css`) or an empty name.
 */
export function designScreenKey(screen: string): string {
  let s = screen.normalize("NFKC").trim().replace(/\\/g, "/");
  s = s.split("/").pop() ?? "";
  const ext = /\.(css|scss|tsx|ts|jsx|js)$/i.exec(s)?.[1]?.toLowerCase();
  if (ext) s = s.slice(0, -(ext.length + 1)).replace(/\.module$/i, "");
  if (ext === "css" || ext === "scss") {
    const mapped = SHEET_SCREEN[s.toLowerCase()];
    if (mapped) s = mapped;
  }
  let k = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  if (APP_WIDE.has(k)) return "";
  if (k.length > 4 && k.endsWith("page")) k = k.slice(0, -4);
  return k;
}

/** Folders of `apps/web/src` that hold no screen (helpers, tests, fixtures). */
const NOT_UI_DIR = /(?:^|\/)(?:hooks|__tests__|test|tests|fixtures|mocks|__mocks__)\//;

/**
 * The interface file a changed path is, or undefined when it is a behind-the-scenes change.
 *
 * A screen file is a `.tsx` (not a test, not a `useX` hook) or a `.css` under `apps/web/src`. Plain `.ts` files there
 * are logic (views, API calls, helpers) and server code is outside the folder, so neither opens a design task.
 *
 * @param path - A repository path with `/` separators (as `git diff --name-only` prints it).
 * @returns The file with its screen and kind, or undefined.
 */
export function uiFileOf(path: string): UiFile | undefined {
  const p = path.trim().replace(/^\.\//, "");
  if (!p.startsWith("apps/web/src/") || p.includes("..")) return undefined;
  const rest = p.slice("apps/web/src/".length);
  if (NOT_UI_DIR.test(rest)) return undefined;
  const name = rest.split("/").pop() ?? "";
  if (/\.(?:test|spec|stories)\.[jt]sx?$/.test(name)) return undefined;
  // App-wide files (main, App, the shared style sheets) are no screen.
  if (!designScreenKey(name)) return undefined;
  if (name.endsWith(".css")) return { path: p, screen: name, kind: "styles" };
  if (!name.endsWith(".tsx")) return undefined;
  const base = name.slice(0, -".tsx".length);
  // A hook in a .tsx file (`useThing.tsx`) has no screen of its own.
  if (/^use[A-Z]/.test(base) || !base) return undefined;
  return { path: p, screen: base, kind: rest.startsWith("pages/") ? "page" : "component" };
}

/** One screen a change touched, with its files (most changed lines first). */
export interface ChangedScreen {
  /** The dedupe key's screen part: {@link designScreenKey} of the screen, or {@link SEVERAL_SCREENS}. */
  key: string;
  screen: string;
  files: string[];
  /** Lines added and removed in its files (0 when the counts are unknown). */
  lines: number;
}

/**
 * The screens a change touched: one entry per screen, the busiest first. Past
 * {@link AUTO_DESIGN_LIMITS.screensPerChange} the rest are folded into one {@link SEVERAL_SCREENS} entry, so a wide
 * change still reaches the design doc without flooding the queue.
 *
 * @param files - The changed paths, or `{ path, added, removed }` rows (numstat). A file with no changed line is skipped.
 * @returns The screens (empty for a behind-the-scenes change).
 */
export function changedScreens(files: ReadonlyArray<string | { path: string; added?: number; removed?: number }>): ChangedScreen[] {
  const by = new Map<string, ChangedScreen>();
  for (const f of files) {
    const row = typeof f === "string" ? { path: f } : f;
    const counted = typeof f !== "string" && (row.added !== undefined || row.removed !== undefined);
    const lines = (Number(row.added) || 0) + (Number(row.removed) || 0);
    if (counted && !lines) continue;
    const ui = uiFileOf(row.path);
    if (!ui) continue;
    const key = designScreenKey(ui.screen);
    const s = by.get(key) ?? { key, screen: ui.screen, files: [], lines: 0 };
    // The component's name reads better than its style sheet's (RunsPage, not runs-page.css).
    if (ui.kind !== "styles" && s.screen.endsWith(".css")) s.screen = ui.screen;
    if (!s.files.includes(ui.path)) s.files.push(ui.path);
    s.lines += lines;
    by.set(key, s);
  }
  const all = [...by.values()].sort((a, b) => b.lines - a.lines || a.screen.localeCompare(b.screen));
  const max = AUTO_DESIGN_LIMITS.screensPerChange;
  if (all.length <= max) return all;
  const rest = all.slice(max - 1);
  return [
    ...all.slice(0, max - 1),
    { key: SEVERAL_SCREENS, screen: rest.map((s) => s.screen).join(", ").slice(0, 120), files: rest.flatMap((s) => s.files), lines: rest.reduce((n, s) => n + s.lines, 0) },
  ];
}

/**
 * The dedupe key of a screen on a day: one automatic design task per screen per local day.
 *
 * @param day - The local day (`YYYY-MM-DD`).
 * @param screenKey - {@link ChangedScreen.key}.
 */
export function autoDesignKey(day: string, screenKey: string): string {
  return `${day}|${screenKey}`;
}

/**
 * Drops dedupe keys older than {@link AUTO_DESIGN_LIMITS.keepDays} days.
 *
 * @param keys - Key → the design task's id.
 * @param today - The local day (`YYYY-MM-DD`).
 * @returns The keys still kept.
 */
export function pruneAutoDesignKeys(keys: Readonly<Record<string, string>>, today: string): Record<string, string> {
  const cut = new Date(`${today}T00:00:00Z`).getTime() - AUTO_DESIGN_LIMITS.keepDays * 86_400_000;
  return Object.fromEntries(Object.entries(keys).filter(([k]) => {
    const t = new Date(`${k.slice(0, 10)}T00:00:00Z`).getTime();
    return Number.isFinite(t) && t >= cut;
  }));
}

/** Where a change came from: an inbox task's run or a commit on `main`. */
export interface DesignChangeSource {
  /** The inbox task that made it (absent for a commit made outside the inbox). */
  taskId?: string;
  branch?: string;
  /** The commit (any length; 7 characters are shown). */
  sha?: string;
  /** What changed in a line: the task's title or the commit's subject (data, cut). */
  what: string;
}

/** A design task to open: its title, goal and dedupe key. */
export interface AutoDesignPlan {
  key: string;
  screen: string;
  title: string;
  goal: string;
}

/**
 * The design tasks a change opens: one per changed screen that has no task yet today.
 *
 * @param input - The changed files, where the change came from, the local day and the keys already used.
 * @returns The tasks to open (empty when nothing on screen changed or every screen has its task today).
 */
export function planAutoDesign(input: {
  files: ReadonlyArray<string | { path: string; added?: number; removed?: number }>;
  source: DesignChangeSource;
  day: string;
  seen: Readonly<Record<string, string>>;
}): AutoDesignPlan[] {
  const { source } = input;
  const what = source.what.replace(/\s+/g, " ").trim().slice(0, AUTO_DESIGN_LIMITS.whatChars);
  const from = [
    source.taskId ? `inbox task ${source.taskId}` : "a commit on main",
    source.branch ? `branch ${source.branch}` : "",
    source.sha ? `commit ${source.sha.slice(0, 7)}` : "",
  ].filter(Boolean).join(", ");
  const out: AutoDesignPlan[] = [];
  for (const s of changedScreens(input.files)) {
    const key = autoDesignKey(input.day, s.key);
    if (input.seen[key]) continue;
    const list = s.files.slice(0, AUTO_DESIGN_LIMITS.filesPerTask);
    const more = s.files.length - list.length;
    const change = [
      `The screen's code changed (${from}): ${what || "no description"}.`,
      `Changed files: ${list.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
      "Update its board (or add one if the screen has none) to match the code now; show the old board next to the new one when the look changed.",
    ].join("\n");
    out.push({ key, screen: s.screen, title: `עיצוב: ${s.screen}`.slice(0, 160), goal: designTaskGoal({ screen: s.screen, change, refs: "" }) });
  }
  return out;
}

/*
 * One open design task per screen (Roee, 06.12: "check there are no duplicates": HealthPage, RunsPage + runs-page.css,
 * PersonasPage + Personas each waited two or three times). Every way a design task is made (a screen change, the
 * connector's kesher_add_design, a manual add) asks {@link findOpenDesignTask} first and, on a hit, adds its change to
 * that task's goal ({@link mergeDesignGoal}) instead of opening another. {@link planDesignDedupe} folds the duplicates
 * made before the guard, once on load.
 */

/** The fields of a task the duplicate guard reads. */
export interface DesignDupTask {
  id: string;
  title: string;
  goal: string;
  status: string;
  kind?: string;
  /** Set once a run started (a task that ran keeps its work, so it is never folded away). */
  startedAt?: number;
  /** A Gemini chat agent's lease (it is working on the task). */
  chat?: unknown;
}

/** Statuses of a design task that has not started yet: a new change for its screen joins it. */
const NOT_STARTED = new Set(["waiting", "queued", "deferred-quota"]);

/** Statuses of a design proposal that waits for Roee (new, or sent back for changes). */
const OPEN_PROPOSAL = new Set(["new", "changes"]);

/** The most characters a merged goal keeps (the task inbox's goal limit). */
const GOAL_MAX = 6000;

/**
 * The screen key of a design task: from its goal's `Design the screen "X"` line ({@link designTaskGoal}), else from its
 * title without the `עיצוב:` / `Design:` prefix.
 *
 * @param t - The task's title and goal.
 * @returns {@link designScreenKey} of its screen ("" when it names none or an app-wide file).
 */
export function designTaskKey(t: Pick<DesignDupTask, "title" | "goal">): string {
  const named = /^Design the screen "([^"\n]{1,160})"/m.exec(t.goal)?.[1];
  const screen = named ?? t.title.replace(/^\s*(?:עיצוב|design)\s*[:\-–—]\s*/i, "");
  return designScreenKey(screen);
}

/**
 * What a design task's goal asks to change: the `What to change:` part of a {@link designTaskGoal} goal, or the whole
 * goal when it was written by hand.
 */
function changeOf(goal: string): string {
  const m = /What to change: ([\s\S]*?)(?:\nReference boards:|\nHebrew and English,|$)/.exec(goal);
  return (m?.[1] ?? goal).trim();
}

/**
 * The open design task a new design task for the same screen joins: the oldest one of that screen that has not started
 * (waiting, queued or deferred). A running one does not count: its run already read its goal, so a change that comes now
 * gets a task of its own after it.
 *
 * @param tasks - The task inbox's tasks.
 * @param key - {@link designTaskKey} of the new task ("" never matches).
 * @returns The task to join, or undefined.
 */
export function findOpenDesignTask<T extends DesignDupTask>(tasks: readonly T[], key: string): T | undefined {
  if (!key) return undefined;
  return tasks.find((t) => t.kind === "design" && NOT_STARTED.has(t.status) && designTaskKey(t) === key);
}

/**
 * The open design proposal of a screen: one that waits for Roee's review (new or sent back for changes). A design task
 * for that screen would make a second board of it.
 *
 * @param proposals - The Designs tab's proposals.
 * @param key - {@link designScreenKey} of the screen.
 * @returns The proposal, or undefined.
 */
export function findOpenDesignProposal<P extends { id: string; screen: string; state: string }>(proposals: readonly P[], key: string): P | undefined {
  if (!key) return undefined;
  return proposals.find((p) => OPEN_PROPOSAL.has(p.state) && designScreenKey(p.screen) === key);
}

/**
 * An open design task's goal with one more change for its screen added at the end, once: a change already in the goal
 * (the same text, or the same commit) is not added again. The goal stays within the inbox's 6000 characters.
 *
 * @param goal - The open task's goal.
 * @param newGoal - The goal the new task would have had (its `What to change:` part is taken).
 * @param sha - The commit of the change, when it came from one.
 * @returns The goal to keep (the same string when nothing was added).
 */
export function mergeDesignGoal(goal: string, newGoal: string, sha?: string): string {
  const change = changeOf(newGoal).replace(/\s+\n/g, "\n");
  const short = sha ? sha.slice(0, 7) : "";
  if (!change || goal.includes(change) || (short && goal.includes(`(commit ${short})`))) return goal;
  const head = `\n\nAlso changed since${short ? ` (commit ${short})` : ""}: `;
  const room = GOAL_MAX - goal.length - head.length;
  if (room < 40) return goal;
  return `${goal}${head}${change.slice(0, room)}`;
}

/** One duplicate folded into the task that stays. */
export interface DesignFold {
  /** The duplicate (it is closed). */
  id: string;
  /** The task that stays (the oldest of the screen). */
  into: string;
}

/**
 * The duplicate design tasks to fold: per screen, the oldest open task stays and every later one that never started
 * and no Gemini agent holds is folded into it (its change added to the stay's goal). Running, ended, started and leased
 * tasks are never touched. Running it again on its own result finds nothing (idempotent).
 *
 * @param tasks - The task inbox's tasks, oldest first.
 * @returns The folds, and the merged goal of each task that stays.
 */
export function planDesignDedupe(tasks: readonly DesignDupTask[]): { folds: DesignFold[]; goals: Map<string, string> } {
  const folds: DesignFold[] = [];
  const goals = new Map<string, string>();
  const keep = new Map<string, DesignDupTask>();
  for (const t of tasks) {
    // Running and ended tasks are never touched (nor counted: a running one already read its goal).
    if (t.kind !== "design" || !NOT_STARTED.has(t.status)) continue;
    const key = designTaskKey(t);
    if (!key) continue;
    const stay = keep.get(key);
    if (!stay) {
      keep.set(key, t);
      continue;
    }
    // Only a task that never ran and that nobody holds is folded.
    if (t.startedAt !== undefined || t.chat) continue;
    goals.set(stay.id, mergeDesignGoal(goals.get(stay.id) ?? stay.goal, t.goal));
    folds.push({ id: t.id, into: stay.id });
  }
  return { folds, goals };
}
