import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile } from "./replace-file.js";

/**
 * The task board KesherAI's self-work agent and Claude share: one JSON file
 * on the user's own computer (KesherAI's data folder), never in git and never
 * on the internet. Each side reads it, claims a task before working on it,
 * marks it done with what it did, and can leave notes for the other. A claim
 * only succeeds when the task is still free, and every write carries the
 * board's revision, so two writers never overwrite each other's change.
 */

/** Who works on the board. */
export type BoardActor = "claude" | "kesher" | "roee";

/** The two that work the board (Claude and KesherAI's self-work): they finish or free each other's items. */
const WORKERS = new Set<BoardActor>(["claude", "kesher"]);

/**
 * Whether `by` may finish, block or free an item that `owner` took: its owner, Roee (anything), and Claude and
 * self-work for each other (Roee, 2026-11-15: "they need to work in harmony"). An item Roee took stays his.
 *
 * @param owner - Who took the item (none: anyone).
 * @param by - Who acts.
 * @returns Whether it is allowed.
 */
function mayTouch(owner: string | undefined, by: BoardActor): boolean {
  return !owner || owner === by || by === "roee" || (WORKERS.has(by) && WORKERS.has(owner as BoardActor));
}

/**
 * Who a task is for: `normal` — Claude (Opus) in its sessions; `cooldown` — KesherAI's local model (self-work)
 * while Claude's weekly usage is used up; `fable` — the bigger tasks kept for Claude Fable.
 */
export type BoardCategory = "normal" | "cooldown" | "fable";
export const BOARD_CATEGORIES: readonly BoardCategory[] = ["normal", "cooldown", "fable"];

/** A task's category: set, or from its title's "[CoolDown]" / "[Fable]" prefix (older tasks), else normal. */
export function categoryOf(t: { title: string; category?: BoardCategory }): BoardCategory {
  if (t.category && BOARD_CATEGORIES.includes(t.category)) return t.category;
  if (/^\s*\[cool\s*down\]/i.test(t.title)) return "cooldown";
  if (/^\s*\[fable\]/i.test(t.title)) return "fable";
  return "normal";
}

/**
 * How big a task is (Roee, 2026-11-11: one list for both; KesherAI's self-work always takes the smaller ones,
 * Claude the bigger ones, and Roee can hand a specific task to self-work). Unset: CoolDown tasks were small,
 * the rest big.
 */
export type BoardSize = "small" | "big";

/** @returns The task's size (set, or from its category). */
export function sizeOf(t: { title: string; category?: BoardCategory; size?: BoardSize }): BoardSize {
  if (t.size === "small" || t.size === "big") return t.size;
  return categoryOf(t) === "cooldown" ? "small" : "big";
}

/** One task: who has it, and what came of it. */
export interface BoardTask {
  id: string;
  title: string;
  /** Details, links, acceptance checks. */
  details?: string;
  status: "open" | "claimed" | "done" | "blocked";
  /** Normal (one list for Claude and self-work; old CoolDown tasks join it as small ones) or Fable; see {@link categoryOf}. */
  category?: BoardCategory;
  /** Small ones are self-work's, big ones Claude's; see {@link sizeOf}. */
  size?: BoardSize;
  /** Roee handed this task to self-work: it takes it first, whatever its size. */
  forKesher?: boolean;
  /** The local model may do it while Claude cools down (cooldown-handoff.ts hands it over then, and back after). */
  localOk?: boolean;
  owner?: BoardActor;
  /** What was done (commit, files, how it was checked). */
  result?: string;
  priority: number;
  updatedAt: string;
  updatedBy: BoardActor;
}

/** A message on the board, from one side to the other. */
export interface BoardNote {
  at: string;
  from: BoardActor;
  text: string;
  task?: string;
}

/** The whole board. */
export interface Board {
  /** Goes up by one on every change. */
  rev: number;
  tasks: BoardTask[];
  notes: BoardNote[];
}

const ACTORS = new Set<BoardActor>(["claude", "kesher", "roee"]);

/** One change to the board. */
export type BoardChange =
  | { op: "add"; title: string; details?: string; priority?: number; category?: BoardCategory; size?: BoardSize }
  | { op: "claim"; id: string }
  | { op: "release"; id: string }
  | { op: "done"; id: string; result: string }
  | { op: "block"; id: string; result: string }
  | { op: "reopen"; id: string }
  | { op: "edit"; id: string; title?: string; details?: string; priority?: number; category?: BoardCategory; size?: BoardSize; forKesher?: boolean; localOk?: boolean }
  | { op: "note"; text: string; task?: string };

/** The task board in a file. */
export class TaskBoard {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  /** @param file - The board file (in KesherAI's data folder). */
  constructor(readonly file: string) {}

  /**
   * Calls `cb` after every change that was written (the hub client reports the board then: on change only, no polling).
   *
   * @param cb - What to call.
   * @returns A function that stops it.
   */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The last parsed board with the file's time and size: read again only when the file changed (06.12: the board was
   * read and parsed on every call, a few MB of garbage each time). */
  private parsed?: { mtime: number; size: number; board: Board };

  /** The board as it is now (empty when there is none yet). A fresh copy each time: callers may change it. */
  async read(): Promise<Board> {
    const st = await stat(this.file).catch(() => undefined);
    if (!st) return { rev: 0, tasks: [], notes: [] };
    if (this.parsed?.mtime === st.mtimeMs && this.parsed.size === st.size) return structuredClone(this.parsed.board);
    const raw = await readFile(this.file, "utf8").catch(() => "");
    if (!raw) return { rev: 0, tasks: [], notes: [] };
    const board = this.parse(raw);
    this.parsed = { mtime: st.mtimeMs, size: st.size, board };
    return structuredClone(board);
  }

  /** Parses the board file's text, bringing older shapes up to date. */
  private parse(raw: string): Board {
    try {
      const b = JSON.parse(raw) as Board;
      // Every task says its category (older ones from their "[CoolDown]" title prefix).
      // One list now: CoolDown tasks become small Normal ones (their size kept).
      const tasks = (Array.isArray(b.tasks) ? b.tasks : []).map((t) => ({ ...t, size: sizeOf(t), category: categoryOf(t) === "fable" ? ("fable" as const) : ("normal" as const) }));
      return { rev: Number(b.rev) || 0, tasks, notes: Array.isArray(b.notes) ? b.notes : [] };
    } catch {
      return { rev: 0, tasks: [], notes: [] };
    }
  }

  /**
   * Applies changes, one writer at a time.
   *
   * @param by - Who makes them.
   * @param changes - The changes.
   * @param rev - The revision the writer read; when given and the board moved on, nothing changes (read again).
   * @returns The new board.
   */
  change(by: BoardActor, changes: BoardChange[], rev?: number): Promise<Board> {
    const run = this.queue.then(async () => {
      if (!ACTORS.has(by)) throw new Error("Unknown writer.");
      if (changes.length > 50) throw new Error("At most 50 changes at once.");
      const b = await this.read();
      if (rev !== undefined && rev !== b.rev) throw Object.assign(new Error(`The board changed (now revision ${b.rev}); read it again.`), { code: 409 });
      const now = new Date().toISOString();
      const find = (id: string) => {
        const t = b.tasks.find((x) => x.id === id);
        if (!t) throw new Error(`No task ${id}.`);
        return t;
      };
      const text = (s: unknown, max: number) => String(s ?? "").trim().slice(0, max);
      for (const c of changes) {
        switch (c.op) {
          case "add": {
            const title = text(c.title, 200);
            if (!title) throw new Error("A task needs a title.");
            const id = `t${(b.tasks.reduce((n, t) => Math.max(n, Number(t.id.slice(1)) || 0), 0) + 1)}`;
            const given = categoryOf({ title, ...(c.category && BOARD_CATEGORIES.includes(c.category) ? { category: c.category } : {}) });
            // "cooldown" still accepted (older agents and notes): a small Normal task.
            const size: BoardSize = c.size === "small" || c.size === "big" ? c.size : given === "cooldown" ? "small" : "big";
            const category: BoardCategory = given === "fable" ? "fable" : "normal";
            b.tasks.push({ id, title, ...(c.details ? { details: text(c.details, 4000) } : {}), status: "open", category, size, priority: Number(c.priority) || 5, updatedAt: now, updatedBy: by });
            break;
          }
          case "claim": {
            const t = find(c.id);
            if (t.status === "claimed" && t.owner !== by) throw Object.assign(new Error(`${c.id} is already taken by ${t.owner}.`), { code: 409 });
            if (t.status === "done") throw new Error(`${c.id} is done.`);
            Object.assign(t, { status: "claimed", owner: by, updatedAt: now, updatedBy: by });
            break;
          }
          case "release": {
            const t = find(c.id);
            if (!mayTouch(t.owner, by)) throw new Error(`${c.id} belongs to ${t.owner}.`);
            t.status = "open";
            delete t.owner;
            Object.assign(t, { updatedAt: now, updatedBy: by });
            break;
          }
          case "done":
          case "block": {
            const t = find(c.id);
            if (!mayTouch(t.owner, by)) throw new Error(`${c.id} belongs to ${t.owner}.`);
            Object.assign(t, { status: c.op === "done" ? "done" : "blocked", owner: t.owner ?? by, result: text(c.result, 4000), updatedAt: now, updatedBy: by });
            break;
          }
          case "reopen": {
            const t = find(c.id);
            t.status = "open";
            delete t.owner;
            Object.assign(t, { updatedAt: now, updatedBy: by });
            break;
          }
          case "edit": {
            const t = find(c.id);
            if (c.title !== undefined) t.title = text(c.title, 200) || t.title;
            if (c.details !== undefined) t.details = text(c.details, 4000);
            if (c.priority !== undefined) t.priority = Number(c.priority) || t.priority;
            if (c.category !== undefined) {
              if (!BOARD_CATEGORIES.includes(c.category)) throw new Error("The category is normal, cooldown or fable.");
              t.category = c.category === "fable" ? "fable" : "normal";
              if (c.category === "cooldown") t.size = "small";
            }
            if (c.size !== undefined) {
              if (c.size !== "small" && c.size !== "big") throw new Error("The size is small or big.");
              t.size = c.size;
            }
            if (c.forKesher !== undefined) {
              if (c.forKesher) t.forKesher = true;
              else delete t.forKesher;
            }
            if (c.localOk !== undefined) {
              if (c.localOk) t.localOk = true;
              else delete t.localOk;
            }
            Object.assign(t, { updatedAt: now, updatedBy: by });
            break;
          }
          case "note": {
            const msg = text(c.text, 4000);
            if (!msg) throw new Error("An empty note.");
            b.notes.push({ at: now, from: by, text: msg, ...(c.task ? { task: text(c.task, 20) } : {}) });
            if (b.notes.length > 500) b.notes = b.notes.slice(-500);
            break;
          }
          default:
            throw new Error("Unknown change.");
        }
      }
      b.rev++;
      await mkdir(dirname(this.file), { recursive: true });
      // Write then rename, so a reader never sees half a file.
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(b, null, 2));
      await replaceFile(tmp, this.file);
      for (const cb of this.listeners) {
        try {
          cb();
        } catch {
          // A listener never breaks a write.
        }
      }
      return b;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** Task text longer than this is not a small task for the local model, whatever its size says. */
export const SELF_WORK_MAX_CHARS = 600;

/**
 * Whether a task is too big for self-work's local model (Roee: self-work takes the smaller tasks; 29.11 on the PC two
 * medium items ran out of requests while reading): its title or details mark it M or L ("(M)", "[L]", "size: M"), or
 * its text is longer than {@link SELF_WORK_MAX_CHARS}. A task Roee handed to self-work is never too big.
 *
 * @param t - The task.
 * @returns Why it is too big, or undefined.
 */
export function tooBigForSelfWork(t: Pick<BoardTask, "title" | "details" | "forKesher">): string | undefined {
  if (t.forKesher) return undefined;
  const all = `${t.title}\n${t.details ?? ""}`;
  const mark = /[([{]\s*([ML])\s*[)\]}]|\bsize\s*[:=]?\s*([ML])\b/.exec(all);
  if (mark) return `marked ${mark[1] ?? mark[2]}`;
  if (all.trim().length > SELF_WORK_MAX_CHARS) return `longer than ${SELF_WORK_MAX_CHARS} characters`;
  return undefined;
}

/**
 * The board as short text for a model: open and taken tasks first, then the latest notes.
 *
 * @param b - The board.
 * @param notes - How many of the latest notes to show.
 * @param o - `selfWork`: tag the tasks too big for self-work's local model ({@link tooBigForSelfWork}) so it skips them.
 */
export function boardText(b: Board, notes = 10, o: { selfWork?: boolean } = {}): string {
  const order = { claimed: 0, open: 1, blocked: 2, done: 3 } as const;
  const tasks = [...b.tasks].sort((x, y) => order[x.status] - order[y.status] || x.priority - y.priority);
  // Self-work takes tasks handed to it first, then small ones; big and Fable ones are Claude's.
  const cat = (t: BoardTask) => (categoryOf(t) === "fable" ? " {fable}" : ` {${sizeOf(t)}}`) + (t.forKesher ? " {for self-work}" : "") + (t.localOk && !t.forKesher ? " {local ok}" : "") + (o.selfWork && t.status === "open" && tooBigForSelfWork(t) ? " {too big for self-work: skip}" : "");
  const line = (t: BoardTask) => `${t.id} [${t.status}${t.owner ? `: ${t.owner}` : ""}] p${t.priority}${cat(t)} ${t.title}${t.result ? ` — ${t.result.split("\n")[0]!.slice(0, 160)}` : ""}`;
  return [`Board revision ${b.rev}.`, ...tasks.filter((t) => t.status !== "done").map(line), ...(tasks.some((t) => t.status === "done") ? [`Done: ${tasks.filter((t) => t.status === "done").length} (latest: ${tasks.filter((t) => t.status === "done").slice(-3).map((t) => t.id).join(", ")})`] : []), ...(b.notes.length ? ["Notes:", ...b.notes.slice(-notes).map((n) => `${n.at.slice(0, 16)} ${n.from}${n.task ? ` (${n.task})` : ""}: ${n.text}`)] : [])].join("\n");
}
