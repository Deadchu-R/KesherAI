/**
 * The hub's "Task chat" (Roee, 27.11): a chat on the hub's Tasks page (and the phone) whose only job is organising the
 * task board, answered by a small model on the PC's processor (cpu-pool.ts, role `chat`).
 *
 * The hub never sees the text: the owner's page seals a {@link TaskChatAsk} to the PC (kind `taskchat`) and the PC seals
 * a {@link TaskChatAnswer} back (kind `taskchat_answer`), like `command` and `command_result`. The model only PROPOSES:
 * its reply is mapped to a short fixed list of {@link TaskChatAction}s by {@link parseModelReply} (anything else is
 * refused), the page shows them as a card, and nothing changes until the owner presses Apply (a second sealed ask that
 * names the proposal's id; the PC applies what it kept, never what the page sends).
 *
 * Plain data and validators only (no Node or browser API): the Worker, the PC and the page share this copy.
 */
import { parseAssignTo, type AssignTo } from "./task-assign.js";
import { isTaskCategory, TASK_CATEGORIES, type TaskCategory } from "./task-category.js";

/** Limits of the task chat (the sealed answer stays far under the envelope cap). */
export const TASK_CHAT_LIMITS = {
  /** What the owner types, in characters. */
  textChars: 600,
  /** A reply's text. */
  replyChars: 700,
  /** Tasks in the board context, and the context's whole size (the small model's window is short). */
  boardTasks: 30,
  boardChars: 3500,
  /** A task's title in the context and in a card. */
  titleChars: 80,
  /** A new task's title and goal. */
  newTitleChars: 120,
  newGoalChars: 600,
  /** Actions one proposal may hold (the model's own; the rule-based bulk ones, see task-chat-intent.ts, may hold {@link TASK_CHAT_LIMITS.bulk}), and parts one split may make. */
  actions: 8,
  /** Most tasks one bulk change (close duplicates, move a group) touches. */
  bulk: 40,
  /** How long the action log keeps a change for Undo (ms): 24 hours. */
  undoMs: 24 * 3_600_000,
  /** Rows of the action log. */
  logRows: 40,
  parts: 6,
  /** Proposals the PC keeps for Apply, and for how long (ms). */
  keepProposals: 12,
  keepMs: 30 * 60_000,
  /** Asks a PC takes in a minute. */
  perMinute: 12,
  /** The model's answer, in tokens. */
  maxTokens: 400,
} as const;

/**
 * What the page asks: `say` (a message), `apply` or `cancel` (a proposal by its id), or `status` (a fixed summary of the
 * board, answered on the PC without the model: the "What runs now?" chip works even while the model is busy or off).
 */
export type TaskChatOp = "say" | "apply" | "cancel" | "status" | "summary" | "undo" | "log" | "getmodel";

/** One ask from the owner's page, sealed to a PC. */
export interface TaskChatAsk {
  /** Matches the answer to the ask. */
  chatId: string;
  op: TaskChatOp;
  /** `say`: the message. */
  text?: string;
  /** `apply`, `cancel`: the proposal's id. */
  proposalId?: string;
  /** `apply` of a destructive proposal (closing many tasks): the owner pressed the separate "Close N tasks" button. */
  confirmBulk?: boolean;
  /** `undo`: the log row to undo (absent: the newest change that can still be undone). */
  logId?: string;
  /** `status`: the language of the summary (the page's own; default English). */
  lang?: "he" | "en";
  /** When the page asked (ms); the PC refuses an old one (a replayed ask does nothing). */
  at: number;
}

/** The executors a new task or "Who does it" may name in this chat (a short list a small model can hold). */
export const TASK_CHAT_EXECUTORS = ["auto", "antigravity", "local", "gemini", "opencode", "ghostcli", "gemini-code", "opus", "claude", "codex"] as const;
/** One of {@link TASK_CHAT_EXECUTORS}. */
export type TaskChatExecutor = (typeof TASK_CHAT_EXECUTORS)[number];

/**
 * One change the chat may propose. Tasks are named by their inbox id (the PC maps the model's short numbers to ids;
 * `title` is the task's own title from the board, for the card). A split is "add each part, then skip the original".
 */
export type TaskChatAction =
  | { op: "add"; title: string; goal?: string; acceptance?: string; category?: TaskCategory; size?: "S" | "M" | "L"; executor: TaskChatExecutor; kind?: "design" }
  | { op: "split"; taskId: string; title: string; parts: Array<{ title: string; goal?: string; after?: number }>; executor: TaskChatExecutor }
  | { op: "category"; taskId: string; title: string; category: TaskCategory }
  | { op: "priority"; taskId: string; title: string; priority: TaskChatPriority }
  | { op: "assign"; taskId: string; title: string; to: AssignTo }
  | { op: "queue" | "unqueue" | "skip" | "run" | "stop"; taskId: string; title: string }
  /** Lead chat only (never proposed by the small model): a Gemini research prompt for the category-ordered queue. */
  | { op: "research"; title: string; topic: string }
  /** Lead chat only: a Kesher Companion command (open, update, repair, restart, stop). */
  | { op: "companion"; title: string; command: "open" | "update" | "repair" | "restart" | "stop" };

/** The ops only the lead chat makes (see {@link TaskChatAction}); the small model's schema does not list them. */
export const LEAD_CHAT_OPS: readonly TaskChatAction["op"][] = ["research", "companion"];

/** A task's weight in the dispatcher's order: `high` is "to the top". */
export type TaskChatPriority = "high" | "normal" | "low";

/** Every action's `op`. `run` starts a task that has not started; `stop` stops a running one (its work so far is kept). */
export const TASK_CHAT_OPS: readonly TaskChatAction["op"][] = ["add", "split", "assign", "category", "priority", "queue", "unqueue", "skip", "run", "stop"];

/** A set of changes waiting for Apply or Cancel. */
export interface TaskChatProposal {
  id: string;
  actions: TaskChatAction[];
  /** It closes or stops tasks in bulk: the card has a separate "Close N tasks" button and Apply needs `confirmBulk`. */
  destructive?: boolean;
}

/** What an answer is: the model's `reply` (maybe with a proposal), the result of `applied`, `cancelled`, or `refused` (with why). */
export type TaskChatKind = "reply" | "applied" | "cancelled" | "refused" | "undone" | "log";

/** One answer from a PC, sealed to the page. */
export interface TaskChatAnswer {
  chatId: string;
  kind: TaskChatKind;
  /** The words to show (never empty). */
  text: string;
  /** `reply`: the changes to confirm. */
  proposal?: TaskChatProposal;
  /** `applied`: the proposal and how many of its steps worked. */
  proposalId?: string;
  done?: number;
  failed?: number;
  /** `log`: the changes of the last 24 hours, newest first. */
  log?: TaskChatLogRow[];
  /** Lead chat: how the message was routed and who was called. */
  lead?: TaskChatLead;
  /** `refused`: the small chat model is not on the PC. The page asks; only the owner's tap (`getmodel`) downloads it. */
  getModel?: TaskChatModelOffer;
}

/** The model the chat offers to download when the PC has none. */
export interface TaskChatModelOffer {
  name: string;
  sizeGb: number;
}

/** Why the lead's priority guess says "important" or "noise" — a key the card translates, never a sentence. */
export type LeadEstimateWhy = "security" | "big" | "work-list" | "board" | "defect" | "small" | "new";

/** The lead's guess on one proposal: how big it is (S/M/L) and whether it matters right now. See `leadEstimate`. */
export interface LeadEstimate {
  size: "S" | "M" | "L";
  priority: "important" | "noise";
  /** Which rule decided the priority (the card shows its own words). */
  why: LeadEstimateWhy;
}

/** The lead chat's routing note on an answer: the route, the worker that was called and where to see its task or run. */
export interface TaskChatLead {
  route: string;
  /** The worker's display name ("Gemini code", "Claude Code", "Local model", "Companion"…). */
  worker: string;
  /** A page of the app (`#/task-inbox`…) where the task or run shows. */
  link?: string;
  /** On a proposal: the size and priority guessed from the live board and work list (leadEstimate, no model). */
  estimate?: LeadEstimate;
}

/** One row of the action log (every applied change, kept 24 hours so it can be undone). */
export interface TaskChatLogRow {
  id: string;
  /** When it was applied (ms). */
  at: number;
  /** What changed, in words (English; the page shows the task titles as they are). */
  text: string;
  /** Whether Undo can still reverse it (not for run / stop, not once undone or when 24 hours passed). */
  undoable: boolean;
  undone?: boolean;
}

/** A task as the chat's context lists it (the PC builds it from the inbox). */
export interface ChatBoardTask {
  taskId: string;
  title: string;
  /** The inbox's state: waiting, queued, running, needs-approval, deferred-quota, done, partial, failed, skipped, declined. */
  state: string;
  executor: string;
  /** Why the last run failed (a short note), for the model's answer to "why did they fail?". */
  why?: string;
  /** Its category and priority now (the log keeps them for Undo). */
  category?: TaskCategory;
  priority?: TaskChatPriority;
  /** When it came into the board (ms), for "stuck for more than a day". */
  addedAt?: number;
}

/** States a task may be skipped in (it has not started), and states "Who does it" / queue may touch. */
export const SKIPPABLE = new Set(["waiting", "queued", "needs-approval", "deferred-quota"]);
export const ASSIGNABLE = new Set(["waiting", "queued", "needs-approval", "deferred-quota", "failed", "partial"]);
const QUEUABLE = new Set(["waiting", "deferred-quota"]);
/** States of a task that is over (its category and place no longer matter). */
const ENDED = new Set(["done", "skipped", "declined"]);
/** States a task may be started from the chat in (after Apply). */
const RUNNABLE = new Set(["waiting", "queued", "needs-approval", "deferred-quota", "failed", "partial"]);

/** The system prompt: short, Hebrew and English, the JSON shape and the few rules (a small model follows little). */
export const TASK_CHAT_SYSTEM = [
  "You organise a task board. Reply with ONE JSON object only, no other text:",
  '{"reply":"short answer in the user\'s language","actions":[...]}',
  "actions (at most 8), each one of:",
  '{"op":"add","title":"...","goal":"...","acceptance":"how to check it is done","category":"0a","size":"S","executor":"auto"}  (size S|M|L; category one of the ids below; fill every field from the sentence)',
  '{"op":"split","id":3,"parts":[{"title":"step 1"},{"title":"step 2","after":1}]}  (new tasks replace task 3, which is skipped; after = the part number it waits for)',
  '{"op":"category","id":3,"category":"0b"} (change category)  {"op":"priority","id":3,"priority":"high"} (high = move to the top; low; normal)',
  '{"op":"assign","id":3,"to":"local"}  to: antigravity, local, gemini, opencode, ghostcli, claude, claude-code',
  '{"op":"queue","id":3} {"op":"unqueue","id":3} {"op":"skip","id":3}  (skip = close a duplicate or unwanted task)',
  '{"op":"run","id":3} (start it now) {"op":"stop","id":3} (stop a running task)',
  `categories: ${TASK_CATEGORIES.join(", ")}.`,
  "A question about the board (what runs, what waits, why): answer it in reply from the board, actions empty.",
  "id is the task's number in the board below. Never invent a number. Only change what the user asked. No code, no commands.",
  "אתה מארגן לוח משימות. ענה באובייקט JSON אחד בלבד, באותה שפה של המשתמש בשדה reply. אם אין שינוי, actions ריק.",
].join("\n");

/**
 * The JSON schema the model's answer is held to (llama.cpp turns it into a grammar, so a small model cannot answer
 * outside the fixed action list). {@link parseModelReply} still checks every action against the board.
 */
export const TASK_CHAT_SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string", maxLength: TASK_CHAT_LIMITS.replyChars },
    actions: {
      type: "array",
      maxItems: TASK_CHAT_LIMITS.actions,
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: [...TASK_CHAT_OPS] },
          id: { type: "integer", minimum: 1, maximum: TASK_CHAT_LIMITS.boardTasks },
          title: { type: "string", maxLength: TASK_CHAT_LIMITS.newTitleChars },
          executor: { type: "string", enum: [...TASK_CHAT_EXECUTORS] },
          to: { type: "string" },
          goal: { type: "string", maxLength: TASK_CHAT_LIMITS.newGoalChars },
          acceptance: { type: "string", maxLength: TASK_CHAT_LIMITS.newGoalChars },
          category: { type: "string", enum: [...TASK_CATEGORIES] },
          size: { type: "string", enum: ["S", "M", "L"] },
          priority: { type: "string", enum: ["high", "normal", "low"] },
          parts: {
            type: "array",
            maxItems: TASK_CHAT_LIMITS.parts,
            items: { type: "object", properties: { title: { type: "string", maxLength: TASK_CHAT_LIMITS.newTitleChars }, after: { type: "integer", minimum: 1, maximum: TASK_CHAT_LIMITS.parts } }, required: ["title"] },
          },
        },
        required: ["op"],
      },
    },
  },
  required: ["reply", "actions"],
} as const;

/**
 * The board as the model sees it: one line per task (`number | title | executor | state`), open tasks first, capped in
 * count and size. Returns the text and the ids by number (number 1 = `ids[0]`). With the user's message, the tasks whose
 * titles share a word with it come first, so a long board still shows the small model the tasks the message is about.
 *
 * @param tasks - The inbox's tasks, oldest first.
 * @param query - The user's message (optional).
 */
export function boardContext(tasks: readonly ChatBoardTask[], query?: string): { text: string; ids: string[]; tasks: ChatBoardTask[] } {
  const open = (t: ChatBoardTask) => !["done", "skipped", "declined"].includes(t.state);
  const words = wordsOf(query ?? "");
  const hit = (t: ChatBoardTask) => words.size > 0 && [...wordsOf(t.title)].some((w) => words.has(w));
  const ordered = [...tasks.filter(open), ...tasks.filter((t) => !open(t)).reverse()];
  const picked = [...ordered.filter(hit), ...ordered.filter((t) => !hit(t))].slice(0, TASK_CHAT_LIMITS.boardTasks);
  const lines: string[] = [];
  const kept: ChatBoardTask[] = [];
  let size = 0;
  for (const t of picked) {
    const why = t.why && (t.state === "failed" || t.state === "partial") ? ` | why: ${clean(t.why, 60)}` : "";
    const line = `${kept.length + 1} | ${clean(t.title, TASK_CHAT_LIMITS.titleChars)} | ${t.executor} | ${t.state}${t.category ? ` | cat ${t.category}` : ""}${why}`;
    if (size + line.length + 1 > TASK_CHAT_LIMITS.boardChars) break;
    size += line.length + 1;
    lines.push(line);
    kept.push(t);
  }
  return { text: lines.length ? lines.join("\n") : "(empty board)", ids: kept.map((t) => t.taskId), tasks: kept };
}

/**
 * The words of a text that can tie a message to a task, lower case: Latin words of four letters or more (so "the",
 * "and" tie nothing), other scripts (Hebrew) from three letters.
 */
function wordsOf(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => w.length >= 4 || /[^a-z0-9]/.test(w)).slice(0, 60));
}

/** How many tasks the status summary names per group before "and N more". */
const STATUS_NAMES = 3;

/**
 * The fixed answer to the "What runs now?" chip (op `status`): counts and the first titles of what runs, what is in the
 * queue, what waits for the owner and what failed. Built on the PC from the board, without the model.
 *
 * @param tasks - The inbox's tasks.
 * @param he - Hebrew (else English).
 * @returns One short paragraph.
 */
export function boardStatus(tasks: readonly ChatBoardTask[], he: boolean): string {
  const groups: Array<[string[], string, string]> = [
    [["running"], "רצות עכשיו", "Running now"],
    [["queued"], "בתור", "In the queue"],
    [["needs-approval"], "מחכות לך", "Waiting for you"],
    [["waiting", "deferred-quota"], "ממתינות", "Waiting"],
    [["failed", "partial"], "נכשלו או חלקיות", "Failed or partial"],
  ];
  const lines: string[] = [];
  for (const [states, h, e] of groups) {
    const list = tasks.filter((t) => states.includes(t.state));
    if (!list.length) continue;
    const names = list.slice(0, STATUS_NAMES).map((t) => `"${clean(t.title, 40)}"`).join(", ");
    const more = list.length > STATUS_NAMES ? (he ? ` ועוד ${list.length - STATUS_NAMES}` : ` and ${list.length - STATUS_NAMES} more`) : "";
    lines.push(`${he ? h : e} (${list.length}): ${names}${more}.`);
  }
  if (!lines.length) return he ? "אין משימות פתוחות בלוח." : "No open tasks on the board.";
  return lines.join("\n");
}

/**
 * A title cut to at most `max` characters at a word boundary (never in the middle of a word); "…" marks a cut.
 * A single word longer than `max` is cut at `max`.
 *
 * @param s - The text.
 * @param max - The most characters, the "…" included.
 */
export function shortTitle(s: string, max = 40): string {
  const t = clean(s, 10_000);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at >= Math.floor(max / 3) ? cut.slice(0, at) : cut).replace(/[\s,.;:\-–—([]+$/u, "")}…`;
}

/** Whether a title already has Hebrew letters (it needs no translation). */
export function hasHebrewLetters(s: string): boolean {
  return /[\u0590-\u05FF]/.test(s);
}

/**
 * The instant first line of the "What runs now?" answer: the counts, then the task that runs (a short title, in Hebrew
 * when `titleOf` has one). Built on the PC from the board, without the model.
 *
 * @param tasks - The inbox's tasks.
 * @param he - Hebrew (else English).
 * @param titleOf - The short title to show for a task (default: its own, cut at a word).
 */
export function boardHeadline(tasks: readonly ChatBoardTask[], he: boolean, titleOf: (t: ChatBoardTask) => string = (t) => shortTitle(t.title, 40)): string {
  const n = (states: string[]) => tasks.filter((t) => states.includes(t.state)).length;
  const parts: Array<[number, string, string]> = [
    [n(["running"]), "רצות", "running"],
    [n(["queued"]), "בתור", "queued"],
    [n(["needs-approval"]), "מחכות לאישור שלך", "waiting for your approval"],
    [n(["waiting", "deferred-quota"]), "ממתינות", "waiting"],
    [n(["failed", "partial"]), "נכשלו או חלקיות", "failed or partial"],
  ];
  const counts = parts.filter(([c]) => c > 0).map(([c, h, e]) => `${c} ${he ? h : e}`);
  if (!counts.length) return he ? "אין משימות פתוחות בלוח." : "No open tasks on the board.";
  const running = tasks.filter((t) => t.state === "running");
  const now = running.length
    ? `${he ? "רצה עכשיו" : "Running now"}: ${running.slice(0, 2).map((t) => `«${titleOf(t)}»`).join(", ")}${running.length > 2 ? (he ? ` ועוד ${running.length - 2}` : ` and ${running.length - 2} more`) : ""}.`
    : he ? "שום דבר לא רץ כרגע." : "Nothing is running right now.";
  return `${he ? "בלוח" : "On the board"}: ${counts.join(he ? ", " : ", ")}.\n${now}`;
}

/** Most tasks the summary and the title translation look at. */
export const SUMMARY_TASKS = 40;

/**
 * The messages for the short natural summary of the board (no JSON: plain sentences), in the owner's language.
 *
 * @param tasks - The inbox's tasks.
 * @param he - Hebrew (else English).
 * @param titleOf - The title to show for a task.
 */
export function summaryMessages(tasks: readonly ChatBoardTask[], he: boolean, titleOf: (t: ChatBoardTask) => string): Array<{ role: "system" | "user"; content: string }> {
  const open = tasks.filter((t) => !["done", "skipped", "declined"].includes(t.state));
  const order = ["running", "needs-approval", "failed", "partial", "queued", "waiting", "deferred-quota"];
  const lines = [...open].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)).slice(0, SUMMARY_TASKS).map((t) => `${t.state} | ${titleOf(t)} | ${t.executor}${t.why ? ` | why: ${clean(t.why, 70)}` : ""}`);
  return [
    {
      role: "system",
      content: `You summarise a task board for its owner. Answer in ${he ? "Hebrew" : "English"}, in 3 to 5 short plain sentences (no JSON, no lists, no code). Say what matters most, what looks stuck (waiting for the owner, running long), and WHY the failed tasks failed, grouped by cause with counts. Use only the lines below; invent nothing.`,
    },
    { role: "user", content: `Counts: ${boardHeadline(tasks, false).split("\n")[0]}\nLines (state | title | who | why):\n${lines.join("\n")}` },
  ];
}

/** One line of text: control characters and runs of spaces collapsed, cut at `max`. */
function clean(s: unknown, max: number): string {
  return (typeof s === "string" ? s : "").replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The first balanced `{...}` of a text (a small model may wrap its JSON in prose or a code fence), or undefined. */
function firstObject(raw: string): string | undefined {
  const start = raw.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i]!;
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return raw.slice(start, i + 1);
  }
  return undefined;
}

/** The result of mapping a model's text: the reply to show, the actions that passed, and notes on what was refused. */
export interface ParsedModelReply {
  ok: boolean;
  reply: string;
  actions: TaskChatAction[];
  /** How many proposed actions were refused (unknown task, wrong state, bad shape). */
  refused: number;
}

/**
 * Maps the model's text to actions. Invalid JSON gives `ok: false` and no actions. Every action is checked against
 * the board the model was shown: a task number must exist, and the change must fit the task's state; a new title is
 * cleaned and cut; executors outside the fixed list are refused.
 *
 * @param raw - The model's text.
 * @param board - The context from {@link boardContext} (its tasks, in number order).
 * @returns The reply and the valid actions (at most {@link TASK_CHAT_LIMITS.actions}).
 */
export function parseModelReply(raw: string, board: readonly ChatBoardTask[]): ParsedModelReply {
  const json = firstObject(typeof raw === "string" ? raw : "");
  let obj: unknown;
  try {
    obj = json ? JSON.parse(json) : undefined;
  } catch {
    obj = undefined;
  }
  if (!obj || typeof obj !== "object") return { ok: false, reply: "", actions: [], refused: 0 };
  const o = obj as Record<string, unknown>;
  const reply = clean(o.reply, TASK_CHAT_LIMITS.replyChars);
  const list = Array.isArray(o.actions) ? o.actions : [];
  const actions: TaskChatAction[] = [];
  let refused = 0;
  const seen = new Set<string>();
  for (const a of list.slice(0, TASK_CHAT_LIMITS.actions * 2)) {
    const m = mapAction(a, board);
    if (!m) {
      refused++;
      continue;
    }
    // The same change twice (a small model repeats itself) counts once.
    const key = JSON.stringify(m);
    if (seen.has(key)) continue;
    seen.add(key);
    if (actions.length < TASK_CHAT_LIMITS.actions) actions.push(m);
    else refused++;
  }
  return { ok: true, reply, actions, refused };
}

/** The executor a model named, or `auto`; undefined when it named one outside the list. */
function executorOf(v: unknown): TaskChatExecutor | undefined {
  if (v === undefined || v === null || v === "") return "auto";
  return (TASK_CHAT_EXECUTORS as readonly unknown[]).includes(v) ? (v as TaskChatExecutor) : undefined;
}

/** One model action checked against the board, or undefined. */
function mapAction(a: unknown, board: readonly ChatBoardTask[]): TaskChatAction | undefined {
  if (!a || typeof a !== "object") return undefined;
  const x = a as Record<string, unknown>;
  const op = x.op;
  if (op === "add") {
    const title = clean(x.title, TASK_CHAT_LIMITS.newTitleChars);
    const executor = executorOf(x.executor);
    if (!title || !executor) return undefined;
    const goal = clean(x.goal, TASK_CHAT_LIMITS.newGoalChars);
    const acceptance = clean(x.acceptance, TASK_CHAT_LIMITS.newGoalChars);
    const size = x.size === "S" || x.size === "M" || x.size === "L" ? x.size : undefined;
    return { op, title, ...(goal ? { goal } : {}), ...(acceptance ? { acceptance } : {}), ...(isTaskCategory(x.category) ? { category: x.category } : {}), ...(size ? { size } : {}), executor };
  }
  if (op !== "split" && op !== "assign" && op !== "category" && op !== "priority" && op !== "queue" && op !== "unqueue" && op !== "skip" && op !== "run" && op !== "stop") return undefined;
  const n = typeof x.id === "number" ? x.id : typeof x.id === "string" && /^\d{1,3}$/.test(x.id) ? Number(x.id) : NaN;
  const t = Number.isInteger(n) ? board[n - 1] : undefined;
  if (!t) return undefined;
  const title = clean(t.title, TASK_CHAT_LIMITS.titleChars);
  if (op === "assign") {
    const to = parseAssignTo(x.to);
    return to && ASSIGNABLE.has(t.state) ? { op, taskId: t.taskId, title, to } : undefined;
  }
  if (op === "category") return isTaskCategory(x.category) && !ENDED.has(t.state) ? { op, taskId: t.taskId, title, category: x.category } : undefined;
  if (op === "priority") return (x.priority === "high" || x.priority === "low" || x.priority === "normal") && SKIPPABLE.has(t.state) ? { op, taskId: t.taskId, title, priority: x.priority } : undefined;
  if (op === "queue") return QUEUABLE.has(t.state) ? { op, taskId: t.taskId, title } : undefined;
  if (op === "unqueue") return t.state === "queued" ? { op, taskId: t.taskId, title } : undefined;
  if (op === "skip") return SKIPPABLE.has(t.state) ? { op, taskId: t.taskId, title } : undefined;
  if (op === "run") return RUNNABLE.has(t.state) ? { op, taskId: t.taskId, title } : undefined;
  if (op === "stop") return t.state === "running" ? { op, taskId: t.taskId, title } : undefined;
  // split: two or more parts, each a title (or {title, goal}); the original must not have started.
  if (!SKIPPABLE.has(t.state) || !Array.isArray(x.parts)) return undefined;
  const parts: Array<{ title: string; goal?: string; after?: number }> = [];
  for (const p of x.parts.slice(0, TASK_CHAT_LIMITS.parts)) {
    const o = typeof p === "string" ? { title: p } : p && typeof p === "object" ? (p as Record<string, unknown>) : {};
    const pt = clean(o.title, TASK_CHAT_LIMITS.newTitleChars);
    const goal = clean(o.goal, TASK_CHAT_LIMITS.newGoalChars);
    // "after" names an EARLIER part (1-based): a part cannot wait for itself or for one that comes later.
    const after = typeof o.after === "number" && Number.isInteger(o.after) && o.after >= 1 && o.after <= parts.length ? o.after : undefined;
    if (pt) parts.push({ title: pt, ...(goal ? { goal } : {}), ...(after ? { after } : {}) });
  }
  return parts.length >= 2 ? { op, taskId: t.taskId, title, parts, executor: executorOf(x.executor) ?? "auto" } : undefined;
}

const ID = /^[\w-]{1,64}$/;

/**
 * Checks an ask from the page (the PC repeats it: the page is not trusted).
 *
 * @param x - Untrusted input.
 */
export function parseTaskChatAsk(x: unknown): TaskChatAsk | undefined {
  if (!x || typeof x !== "object") return undefined;
  const b = x as Record<string, unknown>;
  if (typeof b.chatId !== "string" || !ID.test(b.chatId) || (b.op !== "say" && b.op !== "apply" && b.op !== "cancel" && b.op !== "status" && b.op !== "summary" && b.op !== "undo" && b.op !== "log" && b.op !== "getmodel")) return undefined;
  const at = typeof b.at === "number" && Number.isFinite(b.at) ? b.at : 0;
  if (b.op === "log" || b.op === "getmodel") return { chatId: b.chatId, op: b.op, at };
  if (b.op === "undo") return { chatId: b.chatId, op: "undo", ...(typeof b.logId === "string" && ID.test(b.logId) ? { logId: b.logId } : {}), at };
  if (b.op === "status" || b.op === "summary") return { chatId: b.chatId, op: b.op, lang: b.lang === "he" ? "he" : "en", at };
  if (b.op === "say") {
    const text = clean(b.text, TASK_CHAT_LIMITS.textChars);
    return text ? { chatId: b.chatId, op: "say", text, at } : undefined;
  }
  return typeof b.proposalId === "string" && ID.test(b.proposalId) ? { chatId: b.chatId, op: b.op, proposalId: b.proposalId, ...(b.op === "apply" && b.confirmBulk === true ? { confirmBulk: true } : {}), at } : undefined;
}

/** Re-checks one action received from a PC (shape and sizes only; the page shows it, the PC applies its own copy). */
function cleanAction(a: unknown): TaskChatAction | undefined {
  if (!a || typeof a !== "object") return undefined;
  const x = a as Record<string, unknown>;
  const title = clean(x.title, TASK_CHAT_LIMITS.newTitleChars);
  if (!title || !(TASK_CHAT_OPS as readonly unknown[]).includes(x.op) && !(LEAD_CHAT_OPS as readonly unknown[]).includes(x.op)) return undefined;
  if (x.op === "research") {
    const topic = clean(x.topic, TASK_CHAT_LIMITS.newGoalChars);
    return topic ? { op: "research", title, topic } : undefined;
  }
  if (x.op === "companion") return x.command === "open" || x.command === "update" || x.command === "repair" || x.command === "restart" || x.command === "stop" ? { op: "companion", title, command: x.command } : undefined;
  if (x.op === "add") {
    const executor = executorOf(x.executor);
    const size = x.size === "S" || x.size === "M" || x.size === "L" ? x.size : undefined;
    return executor ? { op: "add", title, executor, ...(clean(x.goal, TASK_CHAT_LIMITS.newGoalChars) ? { goal: clean(x.goal, TASK_CHAT_LIMITS.newGoalChars) } : {}), ...(clean(x.acceptance, TASK_CHAT_LIMITS.newGoalChars) ? { acceptance: clean(x.acceptance, TASK_CHAT_LIMITS.newGoalChars) } : {}), ...(isTaskCategory(x.category) ? { category: x.category } : {}), ...(size ? { size } : {}), ...(x.kind === "design" ? { kind: "design" as const } : {}) } : undefined;
  }
  if (typeof x.taskId !== "string" || !ID.test(x.taskId)) return undefined;
  if (x.op === "category") return isTaskCategory(x.category) ? { op: "category", taskId: x.taskId, title, category: x.category } : undefined;
  if (x.op === "priority") return x.priority === "high" || x.priority === "low" || x.priority === "normal" ? { op: "priority", taskId: x.taskId, title, priority: x.priority } : undefined;
  if (x.op === "assign") {
    const to = parseAssignTo(x.to);
    return to ? { op: "assign", taskId: x.taskId, title, to } : undefined;
  }
  if (x.op === "split") {
    const parts = (Array.isArray(x.parts) ? x.parts : []).slice(0, TASK_CHAT_LIMITS.parts).flatMap((p) => {
      const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
      const pt = clean(o.title, TASK_CHAT_LIMITS.newTitleChars);
      return pt ? [{ title: pt, ...(typeof o.after === "number" && Number.isInteger(o.after) && o.after >= 1 && o.after <= TASK_CHAT_LIMITS.parts ? { after: o.after } : {}) }] : [];
    });
    return parts.length >= 2 ? { op: "split", taskId: x.taskId, title, parts, executor: executorOf(x.executor) ?? "auto" } : undefined;
  }
  return { op: x.op as "queue" | "unqueue" | "skip" | "run" | "stop", taskId: x.taskId, title };
}

/**
 * Checks an answer from a PC.
 *
 * @param x - Untrusted input.
 */
export function parseTaskChatAnswer(x: unknown): TaskChatAnswer | undefined {
  if (!x || typeof x !== "object") return undefined;
  const b = x as Record<string, unknown>;
  if (typeof b.chatId !== "string" || !ID.test(b.chatId)) return undefined;
  const kind = b.kind === "reply" || b.kind === "applied" || b.kind === "cancelled" || b.kind === "refused" || b.kind === "undone" || b.kind === "log" ? b.kind : undefined;
  if (!kind) return undefined;
  const text = clean(b.text, TASK_CHAT_LIMITS.replyChars) || (kind === "reply" ? "…" : kind);
  const out: TaskChatAnswer = { chatId: b.chatId, kind, text };
  const p = b.proposal && typeof b.proposal === "object" ? (b.proposal as Record<string, unknown>) : undefined;
  if (p && typeof p.id === "string" && ID.test(p.id) && Array.isArray(p.actions)) {
    const actions = p.actions.slice(0, TASK_CHAT_LIMITS.bulk).map(cleanAction).filter((a): a is TaskChatAction => !!a);
    if (actions.length) out.proposal = { id: p.id, actions, ...(p.destructive === true ? { destructive: true } : {}) };
  }
  if (Array.isArray(b.log)) {
    out.log = b.log.slice(0, TASK_CHAT_LIMITS.logRows).flatMap((r): TaskChatLogRow[] => {
      const o = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
      if (typeof o.id !== "string" || !ID.test(o.id) || typeof o.at !== "number" || !Number.isFinite(o.at)) return [];
      return [{ id: o.id, at: o.at, text: clean(o.text, 200), undoable: o.undoable === true, ...(o.undone === true ? { undone: true } : {}) }];
    });
  }
  if (typeof b.proposalId === "string" && ID.test(b.proposalId)) out.proposalId = b.proposalId;
  const l = b.lead && typeof b.lead === "object" ? (b.lead as Record<string, unknown>) : undefined;
  if (l && typeof l.route === "string" && typeof l.worker === "string") out.lead = { route: clean(l.route, 20), worker: clean(l.worker, 40), ...(typeof l.link === "string" && /^#\/[\w?=&/-]{1,60}$/.test(l.link) ? { link: l.link } : {}) };
  const g = b.getModel && typeof b.getModel === "object" ? (b.getModel as Record<string, unknown>) : undefined;
  if (g && clean(g.name, 60) && typeof g.sizeGb === "number" && g.sizeGb > 0 && g.sizeGb < 100) out.getModel = { name: clean(g.name, 60), sizeGb: g.sizeGb };
  if (typeof b.done === "number" && Number.isFinite(b.done)) out.done = Math.max(0, Math.min(99, Math.floor(b.done)));
  if (typeof b.failed === "number" && Number.isFinite(b.failed)) out.failed = Math.max(0, Math.min(99, Math.floor(b.failed)));
  return out;
}

/**
 * Whether an ask is too old (or has no time): the PC refuses it, so one captured and delivered again does nothing.
 *
 * @param at - When the page asked (ms).
 * @param now - The PC's clock (ms).
 * @returns True when it must be refused.
 */
export function taskChatStale(at: number, now: number): boolean {
  return !(at > 0) || Math.abs(now - at) > 5 * 60_000;
}

/**
 * A piece of the model's reply while it is still writing, sealed from the PC to the page that asked (kind
 * `taskchat_partial`). Live only: the hub never keeps it, and the full {@link TaskChatAnswer} replaces it.
 */
export interface TaskChatPartial {
  /** The ask this belongs to. */
  chatId: string;
  /** The reply so far (cleaned, at most {@link TASK_CHAT_LIMITS.replyChars}). */
  text: string;
}

/** How often the PC sends a partial reply: at most every `minMs`, at most `max` per answer, only once it has `minChars`. */
export const TASK_CHAT_PARTIAL = { minMs: 700, max: 8, minChars: 12 } as const;

/**
 * Checks a partial reply from a PC.
 *
 * @param x - Untrusted input.
 * @returns The partial, or undefined when it is not one.
 */
export function parseTaskChatPartial(x: unknown): TaskChatPartial | undefined {
  if (!x || typeof x !== "object") return undefined;
  const b = x as Record<string, unknown>;
  if (typeof b.chatId !== "string" || !ID.test(b.chatId)) return undefined;
  const text = clean(b.text, TASK_CHAT_LIMITS.replyChars);
  return text ? { chatId: b.chatId, text } : undefined;
}

/**
 * The `reply` field of the model's JSON answer while it is still being written (the schema puts `reply` first, so it
 * comes before the actions). Reads the JSON string up to its closing quote or the end of what came so far; an escape
 * cut in the middle is left out until the rest arrives.
 *
 * @param raw - The model's output so far.
 * @returns The reply text so far, or undefined when the `reply` value has not started.
 */
export function partialReply(raw: string): string | undefined {
  const m = /"reply"\s*:\s*"/.exec(raw);
  if (!m) return undefined;
  let out = "";
  for (let i = m.index + m[0].length; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === '"') break;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const e = raw[i + 1];
    if (e === undefined) break;
    if (e === "u") {
      const hex = raw.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += e === "n" || e === "r" || e === "t" ? " " : e === "b" || e === "f" ? "" : e;
    i++;
  }
  return out;
}

/**
 * Paces partial replies for one answer: says whether this text should be sent now (it grew, enough time passed since
 * the last one, and fewer than {@link TASK_CHAT_PARTIAL.max} went).
 *
 * @param now - The clock (ms); injectable for tests.
 * @returns A function taking the reply so far and returning the cleaned text to send, or undefined to skip it.
 */
export function partialPacer(now: () => number = Date.now): (text: string) => string | undefined {
  let last = -Infinity;
  let sent = 0;
  let prev = "";
  return (text) => {
    const t = clean(text, TASK_CHAT_LIMITS.replyChars);
    if (sent >= TASK_CHAT_PARTIAL.max || t.length < TASK_CHAT_PARTIAL.minChars || t.length <= prev.length) return undefined;
    const at = now();
    if (at - last < TASK_CHAT_PARTIAL.minMs) return undefined;
    last = at;
    sent++;
    prev = t;
    return t;
  };
}
