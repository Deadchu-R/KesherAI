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
  if (name.endsWith(".css")) return { path: p, screen: name, kind: "styles" };
  if (!name.endsWith(".tsx")) return undefined;
  const base = name.slice(0, -".tsx".length);
  // A hook in a .tsx file (`useThing.tsx`) has no screen of its own.
  if (/^use[A-Z]/.test(base) || !base) return undefined;
  return { path: p, screen: base, kind: rest.startsWith("pages/") ? "page" : "component" };
}

/** One screen a change touched, with its files (most changed lines first). */
export interface ChangedScreen {
  /** The dedupe key's screen part: the screen in lower case, or {@link SEVERAL_SCREENS}. */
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
    const key = ui.screen.toLowerCase();
    const s = by.get(key) ?? { key, screen: ui.screen, files: [], lines: 0 };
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
