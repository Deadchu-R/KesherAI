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

// ── Predictive token budget and runaway interceptor (CH-5): a task's token budget from its step estimate, and one
// reflection nudge when the run runs away (past RUNAWAY_FACTOR steps with no accepted edit).

/** The rough tokens of one agent step (a model call plus its tool calls and results). */
export const TOKENS_PER_STEP = 3_000;
/** A run is a runaway when it has taken this many times its estimated steps. */
export const RUNAWAY_FACTOR = 2.5;

/**
 * The rough token budget for a task: its step estimate times the tokens of one step.
 *
 * @param t - The task's own fields (the same input as {@link estimateTaskSteps}).
 * @returns A whole number of tokens.
 */
export function estimateTaskTokenBudget(t: StepEstimateInput): number {
  return estimateTaskSteps(t) * TOKENS_PER_STEP;
}

/** What {@link runawayNudge} reads. */
export interface RunawayInput {
  /** Tool steps so far. */
  steps: number;
  /** The estimate made when the task was queued. */
  estSteps: number;
  /** Accepted edits so far (0: nothing the task changed was accepted). */
  acceptedEdits: number;
  /** The nudge already fired once for this run. */
  nudged?: boolean;
}

/** The runaway reflection nudge, Hebrew. */
export const RUNAWAY_NUDGE_HE = "[KesherAI] הרצה ארוכה יותר מהצפוי מאוד בלי שינוי שאושר: עצור, בדוק את מה שנעשה עד כה וסיכם את התוצאה או החסמים, במקום להמשיך באותו כיוון.";
/** The runaway reflection nudge, English. */
export const RUNAWAY_NUDGE_EN = "[KesherAI] This run is far past its expected steps with no accepted edit: stop, review what was done so far and summarize the result or the blockers, instead of continuing the same way.";

/**
 * The runaway interceptor's one reflection nudge: when a run has taken {@link RUNAWAY_FACTOR} times its estimated
 * steps with no accepted edit, it is asked once to reflect instead of looping on.
 *
 * @param r - The run's progress.
 * @param he - Hebrew (else English).
 * @returns The nudge text, or undefined when it does not fire (already past it, an edit was accepted, or it fired).
 */
export function runawayNudge(r: RunawayInput, he: boolean): string | undefined {
  if (r.nudged || r.acceptedEdits > 0 || r.estSteps <= 0) return undefined;
  if (r.steps < r.estSteps * RUNAWAY_FACTOR) return undefined;
  return he ? RUNAWAY_NUDGE_HE : RUNAWAY_NUDGE_EN;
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
