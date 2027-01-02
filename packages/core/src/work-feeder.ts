/**
 * The work feeder (Roee, 24.12: "all the agents, without a break"): keeps the lines of Codex, GhostCLI and Claude Code
 * fed. Until now a line of the work list became a task only when a person or the lead Claude session made one by hand;
 * the work loop (work-loop.ts) feeds only Antigravity and the local model, and only from research reports. So with 150
 * open lines in one category the coding agents stood still.
 *
 * Every {@link FEED.everyMs} it looks at the executors that may take work now, and gives each empty place the next task:
 *
 * 1. `docs/READY_TASKS.md`: small tasks written to be handed out ({@link readyTasks}).
 * 2. `docs/WORK_LIST.md`: items with a row in docs/KESHERD.md (the row names the files and the test). Left out: items
 *    being built, already built, waiting for the owner, for another item or for a bigger move (D2, D5), tried before, or
 *    too large. An item with no such row is a note, not a task: it needs step 3.
 * 3. When nothing is ready and an agent is free: one task that splits the next items into small ones, in
 *    `docs/READY_TASKS.md` (its branch goes through the usual review and merge before anything of it runs).
 *
 * What touches security, or what the list gives to Claude, goes only to Claude Code. The feeder changes no permission: a
 * task it makes passes the same checks, limits and guards as one made by hand (`TaskInbox.add`), and nothing starts
 * while the inbox is off, paused, outside the autonomous hours, the work loop or the feeder's own switch (Settings ›
 * Task inbox) is off, or the project's drive is not connected. It makes no task for Antigravity or a local model, and
 * nothing that asks for the owner, a key, a download, an install or a release. When agents stand idle and nothing is
 * ready, it says so once, with the reasons, instead of staying silent.
 */
import { readFile } from "node:fs/promises";
import { categoryFromTitle, CLAUDE_DEFAULTS, codexSettingsOf, GHOSTCLI_DEFAULTS, heldDrafts, type InboxState, type InboxTaskView, openWorkItems, type TaskCategory, taskSensitivity, workListLines, type WorkSize } from "@kesher/shared";
import { matchesAny } from "./inbox-policy.js";
import { localDay } from "./work-loop.js";
import { writeFileSafe } from "./replace-file.js";

/** The feeder's numbers. */
export const FEED = {
  /** How often it looks. */
  everyMs: 5 * 60_000,
  /** Tasks kept waiting beyond the ones that run, per executor, so a lane that ends has its next task at once. */
  spare: 1,
  /** At most this many new tasks per look. */
  perPass: 4,
  /** At most this many new tasks a (local) day. */
  dailyCap: 200,
  /** After this many failures in a row among its own tasks it stops until the next day and says so. */
  brake: 4,
  /** At least this long between two "split the list" tasks. */
  splitMs: 4 * 3_600_000,
  /** Agents idle with nothing ready for this long: the owner is told (once per idle spell). */
  idleMs: 10 * 60_000,
  /** The category that goes before the usual order (Roee 23.12: the Rust work first, until it ends). */
  first: "redesign" as TaskCategory,
} as const;

/** The executors the feeder makes tasks for (they start by themselves). */
export type FeedExecutor = "codex" | "ghostcli" | "claude";

/** One executor's room now. */
export interface FeedLane {
  executor: FeedExecutor;
  /** New tasks it can use now (0: full or closed). */
  room: number;
  /** It may take work (on, signed in, under its cap and quota). */
  open: boolean;
}

/** Why an open item is not ready for an agent. */
export type FeedSkip = "owner" | "building" | "built" | "after" | "runtime" | "unclear" | "tried" | "large" | "paths" | "claude-only";

/** One task to make. */
export interface FeedPick {
  /** The item's id: `w-…` of the work list, `RT-…` of the ready tasks, {@link SPLIT_ID} for the split. */
  itemId: string;
  executor: FeedExecutor;
  title: string;
  goal: string;
  category: TaskCategory;
  size: WorkSize;
  /** Only for a ready task: narrower than the inbox's allowed paths. */
  paths?: string[];
  check?: string;
}

/** What {@link planFeed} reads. */
export interface FeedInput {
  /** docs/WORK_LIST.md. */
  workList: string;
  /** docs/READY_TASKS.md ("" when there is none). */
  ready?: string;
  /** docs/KESHERD.md ("" when there is none). */
  kesherd: string;
  tasks: readonly Pick<InboxTaskView, "id" | "title" | "goal" | "note" | "status">[];
  /** Items the feeder already made a task for. */
  made: ReadonlySet<string>;
  lanes: readonly FeedLane[];
  /** Titles of agents that run elsewhere (the lead's cloud agents): an item they name is being built. */
  busyTitles?: readonly string[];
  /** Settings › Task inbox: where a task may write, and the check commands KesherAI may run. */
  allowedPaths: readonly string[];
  commands: readonly string[];
  /** At most this many picks. */
  limit: number;
  /** Whether a text holds private data (the inbox's privacy scan): such a task goes only to Claude Code. */
  holdsPrivate?: (text: string) => boolean;
}

/**
 * Words that say an item cannot be done by an agent alone: it needs the owner's word, a key, a download, an install or a
 * release. Wide on purpose: an item left out by mistake waits for a person, one handed out by mistake does harm.
 */
const NEEDS_OWNER =
  /\b(?:api[ -]?keys?|(?:needs?|with|(?:owner|roee)'?s) (?:an? |the |his )?(?:[\w-]+ )?(?:key|token|password|credential)s?|downloads?|downloading|installs?|installing|(?:npm|pnpm|pip|apt|winget) (?:add|i)|new (?:dependenc(?:y|ies)|crates?)|releases?|publish(?:es|ing)?|approval|approves?|approved|(?:owner|roee) (?:decides?|chooses?|must|has to)|(?:owner|roee)'s (?:ok|yes|choice|decision))\b|להוריד|הורדה|מפתח API|באישור|אישור (?:של|מ)|שחרור גרסה|התקנ[הת]/i;

/** An item's own key at the start of its name (`[M] K38: …` → `K38`, `K-G5: …` → `K-G5`). */
export function itemKey(name: string): string | undefined {
  return /^(?:\[[SML]\]\s*)?([A-Z]{1,3}-?[A-Z]?\d{1,4})\b/.exec(name.trim())?.[1];
}

/** The keys an item says it comes after (`After: K30, K-G7.`). */
export function itemAfter(text: string): string[] {
  const list = /\bAfter:\s*([^.\n]+)/.exec(text)?.[1] ?? "";
  return [...list.matchAll(/\b[A-Z]{1,3}-?[A-Z]?\d{1,4}\b/g)].map((m) => m[0]);
}

/**
 * What docs/KESHERD.md says of its rows: a line with "(built" is finished ("(part built" is not); the "What is left"
 * table says what a row still waits for (one owner per store D2, the runtime D5: a bigger move, not one agent's task);
 * and each row's own line names the files and the test for whoever builds it.
 *
 * @param md - The document.
 */
export function kesherdRows(md: string): { built: Set<string>; blocked: Set<string>; row: Map<string, string> } {
  const built = new Set<string>();
  const blocked = new Set<string>();
  const row = new Map<string, string>();
  for (const line of md.split(/\r?\n/)) {
    const m = /^\|\s*([A-Z]{1,3}-?[A-Z]?\d{1,4})\s*\|\s*([^|]*?)\s*\|/.exec(line);
    if (!m) continue;
    const key = m[1]!;
    // A row of the "left" table starts with its hours.
    if (/^\d+(?:\.\d+)?$/.test(m[2]!)) {
      if (Number(m[2]) === 0) built.add(key);
      else if (/\bD[245]\b|\bTLS\b|\bstays? in the app\b|\bstay\b/.test(line)) blocked.add(key);
      continue;
    }
    if (/\(built\b/i.test(line)) built.add(key);
    if (line.length > (row.get(key)?.length ?? 0)) row.set(key, line.trim());
  }
  return { built, blocked, row };
}

/** One task of docs/READY_TASKS.md. */
export interface ReadyTask {
  id: string;
  title: string;
  text: string;
  size: WorkSize;
  /** Only Claude Code may take it. */
  claude: boolean;
  paths?: string[];
  check?: string;
}

/**
 * Reads docs/READY_TASKS.md: one block per task under `## Tasks`. `### RT-12: Title`, then a line
 * `Size S · Who ANY · Paths apps/kesherd/**, docs/KESHERD.md` (each part optional; `Who CLAUDE`: only Claude Code), an
 * optional line `Check: <command> && <command>`, then what to build. Blocks that start with DONE are left out.
 *
 * @param md - The file.
 */
export function readyTasks(md: string): ReadyTask[] {
  const from = md.search(/^##\s+Tasks\b/m);
  if (from < 0) return [];
  return md.slice(from).split(/^###\s+/m).slice(1).flatMap((block): ReadyTask[] => {
    const [head = "", ...rest] = block.split(/^##\s/m)[0]!.split(/\r?\n/);
    const m = /^(RT-\d{1,5})\s*[:—–-]+\s*(.{4,180}?)\s*$/.exec(head);
    const text = rest.join("\n").trim();
    if (!m || !text || /^DONE\b/.test(text)) return [];
    const meta = /^Size\b.*$/m.exec(text)?.[0] ?? "";
    const paths = (/\bPaths\s+([^·]+)/.exec(meta)?.[1] ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    const check = /^Check:\s*(.+)$/m.exec(text)?.[1]?.replace(/`/g, "").trim();
    return [{ id: m[1]!, title: m[2]!, text, size: (/\bSize\s+([SML])\b/.exec(meta)?.[1] ?? "S") as WorkSize, claude: /\bWho\s+CLAUDE\b/i.test(meta), ...(paths.length ? { paths } : {}), ...(check ? { check } : {}) }];
  });
}

/** A path-like word: at least one folder and a file ending or a trailing slash. */
const PATH_WORD = /(?<![\w./@-])((?:[\w.@-]+\/)+(?:[\w.-]+\.[a-z]{1,5}|(?=[\s,;:)`]|$)))/g;

/** The first folders of this repository a task may be asked to write in: another word with a slash is not a path. */
const REPO_TOPS = /^(?:apps|packages|plugins|docs|tools|native|integrations|scripts|services|\.github)\//;

/**
 * The files or folders a task's text names that lie outside what it may change. A run that needs one of them loses all
 * its work at the end ("outside the allowed paths"), so such an item is not started.
 *
 * @param text - The task's title and goal.
 * @param allowed - The allowed paths.
 */
export function pathsOutside(text: string, allowed: readonly string[]): string[] {
  const out = new Set<string>();
  for (const [, p] of text.matchAll(PATH_WORD)) {
    if (p && REPO_TOPS.test(p) && !matchesAny(p.endsWith("/") ? `${p}x` : p, [...allowed])) out.add(p);
  }
  return [...out];
}

/** The Rust check of a kesherd item, when the owner put `cargo test` on the allowed command list. */
const RUST_CHECK = "cargo test --manifest-path apps/kesherd/Cargo.toml --workspace --locked";

/** What every fed task is told besides the item's own text. */
const FEED_RULES =
  "Before you start, search whether this is already in the code (the list can lag behind it). If it is all there, change nothing and say so. " +
  "If it is bigger than one run, build one complete part with its tests and say exactly what is left.";

/** The id of the "split the list" task in the feeder's memory, and the line that marks it on the board. */
export const SPLIT_ID = "split";
const SPLIT_MARK = "Feeder: split the work list";

/**
 * The task that turns the next items into small ready tasks. It names the documents that were read; a ready file that is
 * not there yet is created, with its format written here.
 *
 * @param items - The open items to split.
 * @param lastId - The last RT id used.
 * @param ready - Whether docs/READY_TASKS.md was read.
 * @param kesherd - Whether docs/KESHERD.md was read.
 */
export function splitGoal(items: readonly string[], lastId: number, ready: boolean, kesherd: boolean): string {
  const format = ready
    ? `its head says the format; ids go on from RT-${lastId + 1}`
    : `create it with a \`## Tasks\` heading; each task is \`### RT-n: Title\`, then a line \`Size S · Who ANY · Paths src/**\`, an optional \`Check: <command>\` line, then what to build; ids go on from RT-${lastId + 1}`;
  return [
    `${SPLIT_MARK}. The coding agents are free and nothing in the lists is ready for them. Write 6 to 12 small tasks at the end of docs/READY_TASKS.md (${format}). Change only that file.`,
    `Take them from these open items (search for each one in docs/WORK_LIST.md${kesherd ? ", and for a K row in docs/KESHERD.md" : ""}):`,
    ...items.map((x) => `- ${x}`),
    "Each task: one place in the code and its test, at most a few hours, no decision of the owner, no device, no install, and nothing that another task in the list must finish first. " +
    `Name the exact files and how to check it. Search the code first and leave out what is already built.${ready ? " A part that the head of that file gives to Claude says Who CLAUDE." : ""}`,
    "Leave out anything that needs an install or a download.",
    "If an item cannot be split without a decision, leave it out and name the decision in your report.",
  ].join("\n");
}

/** One thing that could be handed out, from either list. */
interface Candidate {
  id: string;
  title: string;
  goal: string;
  category: TaskCategory;
  size: WorkSize;
  claude: boolean;
  paths?: string[];
  check?: string;
}

/**
 * Which tasks to make now, and why the other open items were left.
 *
 * @param i - The lists, the board and the lanes.
 * @returns The picks (in the order to make them), how many more are ready and only wait for a free lane, a count per
 * reason, and `split`: the items to split when nothing is ready (the next ones in the work order).
 */
export function planFeed(i: FeedInput): { picks: FeedPick[]; ready: number; skipped: Partial<Record<FeedSkip, number>>; split: string[] } {
  const { built, blocked, row } = kesherdRows(i.kesherd);
  const lines = workListLines(i.workList, { partial: true });
  const status = new Map(lines.map((l) => [l.id, l.status]));
  const items = openWorkItems(i.workList);
  const skipped: Partial<Record<FeedSkip, number>> = {};
  const split: string[] = [];
  const skip = (why: FeedSkip) => void (skipped[why] = (skipped[why] ?? 0) + 1);
  // A finished line counts as built too, for the items that come after it.
  for (const l of lines) {
    const key = l.status === "done" ? itemKey(l.title.replace(/^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?\s+(?:cat\s+\w+\s+)?/i, "")) : undefined;
    if (key) built.add(key);
  }
  const busyKeys = new Set((i.busyTitles ?? []).flatMap((t) => [...t.matchAll(/\b[A-Z]{1,3}-?[A-Z]?\d{1,4}\b/g)].map((m) => m[0])));
  const boardText = `${i.tasks.map((t) => `${t.goal ?? ""}\n${t.note ?? ""}`).join("\n")}\n`;
  const sensitive = (title: string, goal: string, paths: readonly string[] = []) => taskSensitivity({ title, goal, risk: "medium", allowedPaths: [...paths] }).level === "sensitive";
  const tried = (id: string) => i.made.has(id) || new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(boardText);

  const todo: Candidate[] = [];
  for (const t of readyTasks(i.ready ?? "")) {
    if (tried(t.id)) { skip("tried"); continue; }
    if (busyKeys.has(t.id)) { skip("building"); continue; }
    if (NEEDS_OWNER.test(`${t.title}\n${t.text}`)) { skip("owner"); continue; }
    todo.push({ id: t.id, title: t.title, goal: `${t.text.slice(0, 4500)}\n\nReady task: ${t.id} (docs/READY_TASKS.md)\n\n${FEED_RULES}`, category: categoryFromTitle(t.title) ?? FEED.first, size: t.size, claude: t.claude, ...(t.paths ? { paths: t.paths } : {}), ...(t.check ? { check: t.check } : {}) });
  }
  const byId = new Map(items.map((x) => [x.id, x]));
  const drafts = heldDrafts(items, i.tasks.map((t) => ({ id: t.id, status: t.status, title: t.title, goal: t.goal, ...(t.note ? { note: t.note } : {}) })));
  for (const x of items) if (x.waits) skip("owner");
  // heldDrafts gives the category order; the sort is stable, so only the first category moves up.
  for (const d of [...drafts].sort((a, b) => Number(a.category !== FEED.first) - Number(b.category !== FEED.first))) {
    const item = byId.get(d.itemId)!;
    const key = itemKey(item.name);
    if (status.get(d.itemId) !== "next" || /\banother agent\b/i.test(item.text) || (key && busyKeys.has(key))) { skip("building"); continue; }
    if (key && built.has(key)) { skip("built"); continue; }
    if (tried(d.itemId)) { skip("tried"); continue; }
    if (NEEDS_OWNER.test(item.text)) { skip("owner"); continue; }
    // An item is split once, and a sensitive or private one never: its split would be for whoever is free.
    const forSplit = (why: FeedSkip) => {
      skip(why);
      const line = `${d.itemId}: ${d.title.slice(0, 160)}`;
      if (split.length < 8 && !i.made.has(`${SPLIT_ID}:${d.itemId}`) && !sensitive(line, item.text) && !i.holdsPrivate?.(line)) split.push(line);
    };
    const about = key ? row.get(key) : undefined;
    if (!about) { forSplit("unclear"); continue; }
    if (blocked.has(key!)) { forSplit("runtime"); continue; }
    if (itemAfter(item.text).some((k) => !built.has(k))) { skip("after"); continue; }
    if (d.size === "L") { forSplit("large"); continue; }
    const rust = /\bkesherd\b/i.test(i.kesherd) && i.commands.some((c) => c.trim() === "cargo test" || c.trim() === "cargo");
    todo.push({
      id: d.itemId, title: d.title, category: d.category, size: d.size, claude: /\bh,\s*Claude\b/.test(item.text),
      goal: [d.goal.slice(0, 4000), `Its row in docs/KESHERD.md:\n${about.slice(0, 1200)}`, FEED_RULES].join("\n\n"),
      ...(rust ? { check: RUST_CHECK } : {}),
    });
  }

  const room = new Map(i.lanes.filter((l) => l.open).map((l) => [l.executor, l.room]));
  const picks: FeedPick[] = [];
  let ready = 0;
  for (const c of todo) {
    if (pathsOutside(`${c.title}\n${c.goal}`, i.allowedPaths).length || (c.paths ?? []).some((p) => !matchesAny(p.replace(/\*+/g, "x"), [...i.allowedPaths]))) { skip("paths"); continue; }
    const forClaude = c.claude || sensitive(c.title, c.goal, c.paths ?? i.allowedPaths) || i.holdsPrivate?.(`${c.title}\n${c.goal}`) === true;
    if (forClaude && !room.has("claude")) { skip("claude-only"); continue; }
    // Codex first (the best rate of finished tasks), then GhostCLI; Claude Code keeps its room for what only it may do.
    const to = (forClaude ? (["claude"] as const) : (["codex", "ghostcli", "claude"] as const)).find((e) => (room.get(e) ?? 0) > 0);
    if (!to || picks.length >= i.limit) { ready++; continue; }
    room.set(to, room.get(to)! - 1);
    picks.push({ itemId: c.id, executor: to, title: c.title, goal: c.goal, category: c.category, size: c.size, ...(c.paths ? { paths: c.paths } : {}), ...(c.check ? { check: c.check } : {}) });
  }
  return { picks, ready, skipped, split };
}

/** Task states that hold a place in an executor's line. */
const HOLDS = new Set<InboxTaskView["status"]>(["waiting", "queued", "running", "needs-approval", "deferred-quota"]);

/**
 * Each executor's room now, from the inbox's own state (the same facts its settings cards show).
 *
 * @param s - `TaskInbox.state`.
 * @param now - The clock (ms).
 */
export function lanesOf(s: Pick<InboxState, "settings" | "tasks" | "codex" | "ghostcli" | "claude">, now: number): FeedLane[] {
  const lane = (executor: FeedExecutor, open: boolean, parallel: number, left = Infinity): FeedLane => {
    const held = s.tasks.filter((t) => t.runBy === executor && HOLDS.has(t.status)).length;
    return { executor, open, room: open ? Math.max(0, Math.min(parallel + FEED.spare - held, left)) : 0 };
  };
  const cx = codexSettingsOf(s.settings.codex);
  const gc = { ...GHOSTCLI_DEFAULTS, ...s.settings.ghostcli };
  const cs = { ...CLAUDE_DEFAULTS, ...s.settings.claude };
  const left = (cap: number, used: number | undefined) => Math.max(0, cap - (used ?? 0));
  return [
    lane("codex", cx.enabled && !!s.codex && !s.codex.blocked, cx.parallel, left(cx.dailyCap, s.codex?.used)),
    lane("ghostcli", gc.enabled && !!s.ghostcli?.ready && s.ghostcli.answering !== false && !((s.ghostcli.until ?? 0) > now), gc.parallel, left(gc.dailyCap, s.ghostcli?.used)),
    // With "Run tap per task" on, a Claude Code task waits for the owner: the feeder adds none.
    lane("claude", cs.enabled && !cs.askRun && !!s.claude && !s.claude.blocked, 1),
  ];
}

/** The ready tasks' file. */
export const READY_FILE = "docs/READY_TASKS.md";

/** What the feeder remembers between starts. */
interface FeedSaved {
  /** The local day of {@link count}. */
  day: string;
  count: number;
  /** Item id → the task made for it (newest last). */
  made: Record<string, string>;
  /** When the last "split the list" task was made (ms). */
  splitAt?: number;
  /** The last RT id a split task was given room for: two splits not merged yet never write the same ids. */
  splitLast?: number;
  /** It said that the project's drive is not connected. */
  goneTold?: boolean;
  /** The day it stopped after failures in a row. */
  brakeDay?: string;
  /** The day it said that the work list cannot be read. */
  unreadDay?: string;
}

/** What the feeder needs from the app. */
export interface WorkFeederDeps {
  /** Its state file (absent: memory only, as in tests). */
  file?: string;
  now?: () => number;
  /** {@link feederOn}: the switches. */
  enabled: () => boolean;
  /** Whether the project's folder can be reached (its drive is connected). */
  projectThere?: () => boolean;
  /** {@link FeedInput.holdsPrivate}. */
  holdsPrivate?: (text: string) => boolean;
  state: () => Promise<Pick<InboxState, "settings" | "tasks" | "codex" | "ghostcli" | "claude">>;
  /** The lists, from `main`. */
  docs: () => Promise<{ workList?: string; kesherd?: string; ready?: string }>;
  add: (p: FeedPick) => Promise<{ id: string }>;
  /** Titles of the lead's running cloud agents. */
  busyTitles?: () => Promise<readonly string[]>;
  /** Tells the owner (and the lead). */
  notify: (n: { title: string; body: string }) => void;
}

/**
 * Whether the feeder may look now: the inbox on and not paused, the work loop and the feeder's own switch on (both on
 * unless turned off) and a project picked. Any hour: it feeds only cloud executors, which the hours do not hold.
 */
export function feederOn(s: Pick<InboxState["settings"], "enabled" | "paused" | "loop" | "feeder" | "repo">): boolean {
  return s.enabled && !s.paused && s.loop !== false && s.feeder === true && !!s.repo;
}

/**
 * A pick as the inbox's "add task". Always risk "medium": a "low" small task may be moved by itself to the local model
 * or to a free chat agent, and fed work goes to neither.
 */
export function feedAddInput(p: FeedPick) {
  return { title: p.title, goal: p.goal, executor: p.executor, size: p.size, category: p.category, kind: "code", risk: "medium", source: p.itemId.startsWith("RT-") ? "docs/READY_TASKS.md" : "docs/WORK_LIST.md", ...(p.paths ? { paths: p.paths } : {}), ...(p.check ? { check: p.check } : {}) };
}

const SKIP_HE: Record<FeedSkip, string> = {
  owner: "ממתינות לך או למכשיר",
  building: "כבר נבנות",
  built: "כבר נבנו",
  after: "מחכות למשימה אחרת",
  runtime: "חלק ממעבר גדול שצריך לפצל",
  unclear: "עוד לא מנוסחות כמשימה",
  tried: "כבר נוסו",
  large: "גדולות מדי לסוכן אחד",
  paths: "דורשות קבצים שמחוץ למותר",
  "claude-only": "רק ל־Claude Code, שסגור עכשיו",
};

/** The feeder: one light timer; each look reads the two lists only when an executor has room. */
export class WorkFeeder {
  private saved: FeedSaved = { day: "", count: 0, made: {} };
  private loading?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<number>;
  /** The lead's cloud agents seen running at the last look (their end is told once). */
  private cloud = 0;
  /** Since when agents stand idle with nothing ready (ms), and whether that was told. */
  private idle?: { since: number; told: boolean };

  /** @param d - What it needs from the app. */
  constructor(private readonly d: WorkFeederDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private load(): Promise<void> {
    this.loading ??= (async () => {
      if (!this.d.file) return;
      try {
        const x = JSON.parse(await readFile(this.d.file, "utf8")) as Partial<FeedSaved>;
        this.saved = { ...this.saved, ...x, made: x.made && typeof x.made === "object" ? x.made : {}, count: Number(x.count) || 0 };
      } catch {
        // No file yet, or a broken one: it starts empty (items with a task on the board are skipped anyway).
      }
    })();
    return this.loading;
  }

  private async save(): Promise<void> {
    if (!this.d.file) return;
    // Old items fall off: 2,000 is more than the list ever held open.
    this.saved.made = Object.fromEntries(Object.entries(this.saved.made).slice(-2000));
    // Whole or not at all: a crash in the middle must not lose what was already made.
    await writeFileSafe(this.d.file, JSON.stringify(this.saved)).catch(() => undefined);
  }

  /** Starts the looks. The timer never keeps the process alive. */
  start(ms = FEED.everyMs): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), ms);
    this.timer.unref?.();
  }

  /** Stops the looks. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * One look (never two at once).
   *
   * @returns How many tasks it made.
   */
  tick(): Promise<number> {
    this.running ??= this.look().finally(() => (this.running = undefined));
    return this.running;
  }

  private async look(): Promise<number> {
    if (!this.d.enabled()) {
      this.idle = undefined;
      return 0;
    }
    await this.load();
    if (!(await this.projectConnected())) return 0;
    const busyTitles = (await this.d.busyTitles?.().catch(() => undefined)) ?? [];
    if (this.cloud && !busyTitles.length) this.d.notify({ title: "☁ כל סוכני הענן סיימו / All cloud agents ended", body: `${this.cloud} עבדו בבדיקה הקודמת, ועכשיו אף אחד.\nThe lead Claude session has no running agent.` });
    this.cloud = busyTitles.length;
    const now = this.now();
    const day = localDay(now);
    if (this.saved.day !== day) Object.assign(this.saved, { day, count: 0 });
    const s = await this.d.state();
    const lanes = lanesOf(s, now);
    if (!lanes.some((l) => l.room > 0) || this.saved.brakeDay === day || this.saved.count >= FEED.dailyCap) {
      this.idle = undefined;
      return 0;
    }
    if (this.failing(s.tasks)) {
      this.saved.brakeDay = day;
      await this.save();
      this.d.notify({ title: "⏸ הוספת משימות נעצרה להיום / Feeding stopped for today", body: `${FEED.brake} משימות ברצף מרשימת העבודה נכשלו. צריך לבדוק למה לפני שממשיכים.\n${FEED.brake} tasks in a row from the work list failed.` });
      return 0;
    }
    const docs = await this.d.docs();
    if (!docs.workList) {
      // Never silent: from 10.12 to 24.12 the list was over the reader's size limit and everything built on it read "empty".
      if (this.saved.unreadDay !== day) {
        this.saved.unreadDay = day;
        await this.save();
        this.d.notify({ title: "⚠ רשימת העבודה לא נקראת / The work list cannot be read", body: "הסוכנים לא מקבלים משימות חדשות עד שזה יתוקן.\nNo new tasks for the agents until this is fixed (docs/WORK_LIST.md on main)." });
      }
      return 0;
    }
    const plan = planFeed({
      workList: docs.workList,
      kesherd: docs.kesherd ?? "",
      ready: docs.ready ?? "",
      tasks: s.tasks,
      made: new Set(Object.keys(this.saved.made)),
      lanes,
      busyTitles,
      allowedPaths: s.settings.allowedPaths,
      commands: s.settings.commands,
      limit: Math.min(FEED.perPass, FEED.dailyCap - this.saved.count),
      ...(this.d.holdsPrivate ? { holdsPrivate: this.d.holdsPrivate } : {}),
    });
    // Nothing ready and an agent free: one task writes the next small tasks (step 3).
    const free = lanes.filter((l) => l.room > 0 && !s.tasks.some((t) => t.runBy === l.executor && HOLDS.has(t.status)));
    const splitOpen = s.tasks.some((t) => HOLDS.has(t.status) && t.goal.includes(SPLIT_MARK));
    if (!plan.picks.length && !plan.ready && plan.split.length && free.length && !splitOpen && now - (this.saved.splitAt ?? 0) >= FEED.splitMs) {
      this.saved.splitAt = now;
      const lastId = Math.max(this.saved.splitLast ?? 0, ...[...(docs.ready ?? "").matchAll(/^###\s+RT-(\d{1,5})\b/gm)].map((m) => Number(m[1])));
      this.saved.splitLast = lastId + 12;
      const to = (["claude", "codex", "ghostcli"] as const).find((e) => free.some((l) => l.executor === e))!;
      plan.picks.push({ itemId: SPLIT_ID, executor: to, title: "0a – אוטונומיה: לפצל את רשימת העבודה למשימות מוכנות", goal: splitGoal(plan.split, lastId, !!docs.ready, !!docs.kesherd), category: "0a", size: "S", paths: [READY_FILE] });
    }
    let n = 0;
    for (const p of plan.picks) {
      if (!(await this.projectConnected())) break;
      // Each split task is kept under its own key, so failed ones count for the stop; its items are not split again.
      const isSplit = p.itemId === SPLIT_ID;
      const key = isSplit ? `${SPLIT_ID}@${now}` : p.itemId;
      // Written down before the add: a crash or a refused add never makes the same item twice.
      const marks = [key, ...(isSplit ? plan.split.map((x) => `${SPLIT_ID}:${x.split(":")[0]}`) : [])];
      for (const m of marks) this.saved.made[m] = "";
      this.saved.count++;
      await this.save();
      try {
        this.saved.made[key] = (await this.d.add(p)).id;
        n++;
      } catch (e) {
        // Refused (its text, its paths: 400): it stays "tried" and the next item is used at the next look.
        // 409: its part is already held, built or merged.
        if ([400, 409].includes((e as { code?: unknown }).code as number)) continue;
        // Anything else is not the item's fault: forget it and stop, or one fault would use up the whole list.
        for (const m of marks) delete this.saved.made[m];
        this.saved.count--;
        break;
      }
    }
    await this.save();
    this.tellIdle(s.tasks, lanes, plan, n, now);
    return n;
  }

  /** Whether the project's drive is connected; when it is not, the owner is told once. */
  private async projectConnected(): Promise<boolean> {
    const there = this.d.projectThere?.() !== false;
    if (there !== !this.saved.goneTold) {
      this.saved.goneTold = !there;
      await this.save();
      if (!there) this.d.notify({ title: "⚠ הכונן של הפרויקט לא מחובר / The project's drive is not connected", body: "לא נוספות משימות עד שהוא חוזר.\nNo tasks are added until it is back." });
    }
    return there;
  }

  /** Whether the last {@link FEED.brake} tasks it made that ended all failed. */
  private failing(tasks: readonly InboxTaskView[]): boolean {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const ended = Object.values(this.saved.made).map((id) => byId.get(id)).filter((t): t is InboxTaskView => !!t && ["done", "partial", "failed"].includes(t.status));
    // The ones that ended last, not the ones made last: a long run may end after a later short one.
    const last = ended.sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0)).slice(-FEED.brake);
    return last.length === FEED.brake && last.every((t) => t.status === "failed") && (last.at(-1)!.endedAt ?? 0) > this.now() - 24 * 3_600_000;
  }

  /** Tells the owner once when an open executor has nothing at all to do and no item is ready for it. */
  private tellIdle(tasks: readonly InboxTaskView[], lanes: readonly FeedLane[], plan: ReturnType<typeof planFeed>, made: number, now: number): void {
    const empty = lanes.filter((l) => l.open && !tasks.some((t) => t.runBy === l.executor && HOLDS.has(t.status)));
    if (made || !empty.length) {
      this.idle = undefined;
      return;
    }
    this.idle ??= { since: now, told: false };
    if (this.idle.told || now - this.idle.since < FEED.idleMs) return;
    this.idle.told = true;
    const names = empty.map((l) => ({ codex: "Codex", ghostcli: "GhostCLI", claude: "Claude Code" })[l.executor]).join(", ");
    const why = (Object.entries(plan.skipped) as Array<[FeedSkip, number]>).filter(([k]) => k !== "built").sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${v} ${SKIP_HE[k]}`);
    this.d.notify({ title: `💤 ${names}: אין משימות מוכנות / no work is ready`, body: `${why.length ? `ברשימת העבודה: ${why.join(" · ")}.` : "אין משימות פתוחות ברשימת העבודה."}\nThe work list has nothing an agent can start now.` });
  }
}
