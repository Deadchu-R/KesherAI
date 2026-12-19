/**
 * A step estimate for a task-inbox task ("~N steps"), made when the task is queued from the task itself: no model
 * call, one small formula. It is a guide for the progress line ("step 4 of ~11"), not a promise: the real count is
 * whatever the agent does, and the line keeps counting past the estimate.
 */
import { classifyStepError } from "./task-failure.js";

/** What the estimate needs from a task (a subset of an inbox task, so the hub page and the PC card share it). */
export interface StepEstimateInput {
  /** Who runs it after routing. */
  runBy: "antigravity" | "local" | "opus" | "gemini" | "opencode" | "ghostcli" | "gemini-code" | "gemini-chat" | "claude" | "codex";
  /** `research` tasks are estimated by their parts; anything else is code work. */
  kind?: string;
  /** The most files the task may touch. */
  maxFiles: number;
  goal: string;
  /** The check KesherAI runs after the work (empty: none; missing in the summary list: none). */
  check?: string;
  /** The acceptance text: a research task's parts are its list items. */
  acceptance?: string;
}

/** The free-Gemini route plans at most this many parts (the same limit as the research runner). */
export const GEMINI_MAX_PARTS = 3;
/** A big research task (Antigravity, Claude) is counted up to this many parts. */
export const BIG_MAX_PARTS = 8;
/** An estimate is never below this nor above {@link MAX_STEPS}. */
export const MIN_STEPS = 3;
export const MAX_STEPS = 60;

/**
 * The parts of a research task: the list items of its acceptance text (`- x`, `* x`, `1. x`), at least one.
 *
 * @param acceptance - The task's acceptance text.
 * @returns How many parts.
 */
export function researchParts(acceptance: string | undefined): number {
  const items = (acceptance ?? "").split("\n").filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(l)).length;
  return Math.max(1, items);
}

/**
 * Estimates how many agent steps a task takes.
 *
 * - Research: parts x (search + read) + 1 to write the report. The free-Gemini route plans at most
 *   {@link GEMINI_MAX_PARTS} parts; a big research task counts up to {@link BIG_MAX_PARTS}.
 * - Code (Antigravity, the local model, Claude): 3 (look around, plan, wrap up) + about one step per file the task may
 *   touch (at most 15) + one per 400 characters of goal + 2 when there is a check to run and fix.
 *
 * @param t - The task's own fields.
 * @returns A whole number between {@link MIN_STEPS} and {@link MAX_STEPS}.
 */
export function estimateTaskSteps(t: StepEstimateInput): number {
  let n: number;
  if (t.kind === "research") {
    const parts = Math.min(researchParts(t.acceptance), t.runBy === "gemini" ? GEMINI_MAX_PARTS : BIG_MAX_PARTS);
    n = parts * 2 + 1;
  } else {
    n = 3 + Math.min(Math.max(t.maxFiles, 1), 15) + Math.ceil(t.goal.length / 400) + ((t.check ?? "").trim() ? 2 : 0);
  }
  return Math.min(MAX_STEPS, Math.max(MIN_STEPS, Math.round(n)));
}

// ── Readable steps (Roee, 24.11: "it isn't clear what each step means"): an agent's step (a tool and its arguments) as
// one plain line for the task card, the hub and the phone. Only a short target is kept, the user folder as `~`.

/** One step as kept on a task: the tool, a short target, and when. */
export interface StepNote {
  tool: string;
  /** The file, search or command it worked on (short, user folder as `~`). */
  target?: string;
  at: number;
  /** The step failed. */
  error?: boolean;
  /** Why it failed, short and cleaned ("path not allowed: tools/x.json"); shown when the step is tapped. */
  reason?: string;
  /** Whose side the failed step was on, and its code (task-failure.ts). */
  fail?: { side: import("./task-failure.js").FailureSide; code: import("./task-failure.js").FailureCode };
}

const PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "target_file", "dir", "directory", "cwd"];
const QUERY_KEYS = ["pattern", "query", "regex", "search", "glob", "q"];
const CMD_KEYS = ["command", "cmd", "script"];
const URL_KEYS = ["url", "href"];

/** The user folder (Windows, macOS, Linux) as `~`, and a long path cut to its last parts. */
function tidy(s: string, max = 70): string {
  let t = s.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi, "~").replace(/\/(?:home|Users)\/[^/\s"']+/g, "~").replace(/\s+/g, " ").trim();
  // A path inside a run's worktree: from the repo's own folders on.
  t = t.replace(/^.*?[\\/](?=(?:apps|packages|plugins|docs|tools|scripts|src)[\\/])/, "");
  return t.length > max ? `…${t.slice(t.length - max + 1)}` : t;
}

/** The first string under one of the keys. */
function pick(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v;
    if (Array.isArray(v) && typeof v[0] === "string") return v.join(" ");
  }
  return undefined;
}

/**
 * Keeps a step as a {@link StepNote}.
 *
 * @param tool - The tool's name.
 * @param args - Its arguments (an object or a string).
 * @param at - When (ms).
 * @param error - It failed (true), or the error text, which is kept as a short reason.
 * @returns The note.
 */
export function stepNote(tool: string, args: unknown, at: number, error: boolean | string = false): StepNote {
  let target: string | undefined;
  if (typeof args === "string") target = args;
  else if (args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    target = pick(a, CMD_KEYS) ?? pick(a, PATH_KEYS) ?? pick(a, QUERY_KEYS) ?? pick(a, URL_KEYS);
  }
  // A failed step keeps why (a string error is classified: whose side, which code).
  const why = typeof error === "string" && error.trim() ? classifyStepError(error) : undefined;
  return { tool, ...(target ? { target: tidy(target) } : {}), at, ...(error ? { error: true } : {}), ...(why ? { reason: why.reason, fail: why.fail } : {}) };
}

/**
 * A step in plain words.
 *
 * @param s - The step.
 * @param he - Hebrew (else English).
 * @returns One line.
 */
export function describeStep(s: Pick<StepNote, "tool" | "target" | "error">, he: boolean): string {
  const tool = s.tool.toLowerCase();
  const t = s.target ? ` ${s.target}` : "";
  const say = (h: string, e: string) => (he ? h : e) + t;
  let line: string;
  if (/^(bash|shell|run|exec|terminal|powershell|command|run_command|cmd)/.test(tool) || /(_command|_shell)$/.test(tool)) {
    const c = (s.target ?? "").toLowerCase();
    if (/\b(test|vitest|jest|tsx --test|pytest)\b/.test(c)) line = he ? "מריץ בדיקות" : "Running the tests";
    else if (/\b(tsc|build|lint|eslint|typecheck)\b/.test(c)) line = he ? "בודק שהקוד נבנה ותקין" : "Checking the code builds";
    else if (/^git\b/.test(c)) line = say("git:", "git:");
    else line = say("מריץ פקודה:", "Running:");
  } else if (/(read|view|cat|open|get_file|show)/.test(tool)) line = say("קורא", "Reading");
  else if (/(edit|patch|replace|apply|update|str_replace|multi_edit)/.test(tool)) line = say("עורך", "Editing");
  else if (/(write|create|new_file|save)/.test(tool)) line = say("כותב", "Writing");
  else if (/(grep|search|find|glob|rg|ripgrep|codebase)/.test(tool)) line = say("מחפש", "Searching for");
  else if (/(^ls$|list|dir|tree)/.test(tool)) line = say("מסתכל בתיקייה", "Looking in");
  else if (/(fetch|web|http|browse|url)/.test(tool)) line = say("קורא דף", "Reading the page");
  else if (/(todo|plan|think|task)/.test(tool)) line = he ? "מתכנן את הצעדים" : "Planning the steps";
  else if (/(delete|remove|rm)/.test(tool)) line = say("מוחק", "Deleting");
  else line = he ? `משתמש בכלי ${s.tool}${t}` : `Using ${s.tool}${t}`;
  return s.error ? `${line} ${he ? "(נכשל)" : "(failed)"}` : line;
}

/**
 * A task kind for the token budget (docs/research/SYNTHESIS-2026-11-22.md, CH-5 / c-38 B6): what the task mostly
 * asks for, from its `kind` when the caller has one, else a guess from its words.
 */
export type TaskBudgetKind = "bugfix" | "feature" | "research" | "docs" | "other";

/** How much a task of each kind is expected to use, in tokens (input + output, summed over its turns). */
export const TASK_TOKEN_BUDGET: Readonly<Record<TaskBudgetKind, number>> = {
  bugfix: 15_000,
  feature: 40_000,
  research: 20_000,
  docs: 20_000,
  other: 25_000,
};

/** When a task has used this much of its budget without an accepted edit, it gets one reflection nudge. */
export const TASK_BUDGET_NUDGE_FACTOR = 2.5;

/**
 * The kind of a task from its words (its title, goal and category), when nothing says it.
 *
 * @param text - The task's words (title, goal, category text).
 * @returns The kind, `other` when nothing matches.
 */
export function budgetKindOf(text: string): TaskBudgetKind {
  const t = text.toLowerCase();
  if (/\b(docs?|readme|changelog|guide)\b|תיעוד|מסמכים?|ערכ(?:ה|ך) אתח(?:יל|ון)?/i.test(t)) return "docs";
  if (/\b(research|investigate|compare|report)\b|מחקר|לברר|לבדוק את האופציות|השוואה/i.test(t)) return "research";
  if (/\b(fix|bug|broken|error|crash|fails?|regression)\b|תיקון|באג|שבור|נפילה|תקלה/i.test(t)) return "bugfix";
  if (/\b(add|build|create|new|implement|feature|screen|page)\b|להוסיף|לבנות|ליצור|לפתח|מסך|ממשק|פיצ'?ר/i.test(t)) return "feature";
  return "other";
}

/**
 * The token budget of a task: its kind's budget, grown with its step estimate (a small task that needs 4 steps does
 * not need a feature's budget).
 *
 * @param t - The kind ({@link budgetKindOf}), and the step estimate when there is one.
 * @returns Tokens: the kind's budget scaled by steps/12, between half and double of it.
 */
export function taskTokenBudget(t: { kind?: TaskBudgetKind | string; steps?: number } = {}): number {
  const own = t.kind && (TASK_TOKEN_BUDGET as Record<string, number>)[t.kind] !== undefined ? (TASK_TOKEN_BUDGET as Record<string, number>)[t.kind!]! : undefined;
  const base = own ?? TASK_TOKEN_BUDGET.other;
  // A task estimated at about 12 steps is the budget's own size; smaller needs less, larger needs more (at most double).
  const scale = t.steps ? Math.min(2, Math.max(0.5, t.steps / 12)) : 1;
  return Math.round(base * scale);
}

/**
 * Whether a task should get its one reflection nudge (c-38 B6): it is past 2.5× its budget and it still has no
 * accepted file edit.
 *
 * @param used - Tokens the task has used so far.
 * @param budget - Its budget ({@link taskTokenBudget}).
 * @param acceptedEdit - An accepted file edit (or a passing check) happened since it started.
 * @param alreadyNudged - The nudge was already given.
 * @returns Nudge now.
 */
export function budgetNudgeDue(used: number, budget: number, acceptedEdit: boolean, alreadyNudged: boolean): boolean {
  return !alreadyNudged && !acceptedEdit && used > budget * TASK_BUDGET_NUDGE_FACTOR;
}

/**
 * The words of the reflection nudge, sent to the model once (non-blocking): step back and aim at the blockers.
 *
 * @param he - Hebrew (else English).
 * @param used - Tokens used so far (shown rounded to thousands).
 * @param budget - The task's budget.
 * @returns The text the model sees.
 */
export function budgetNudgeText(he: boolean, used: number, budget: number): string {
  const k = (n: number) => Math.round(n / 1000);
  return he
    ? `[KesherAI] חריגה מתקציב הטוקנים: המשימה הזו השתמשה ב-${k(used)}K טוקנים מתוך תקציב של ${k(budget)}K, בלי אף עריכה שהתקבלה. עצור, סכם מה חוסם אותך, ועשה תיקון ישיר וקצר אחד.`
    : `[KesherAI] Token budget exceeded: this task used ${k(used)}K of its ${k(budget)}K budget with no accepted edit. Step back, summarize the blockers, and make one direct short fix.`;
}
