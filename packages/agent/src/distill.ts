import type { AgentEvent, AgentMessage } from "@kesher/shared";
import { OPEN_CHARS } from "./budget.js";

/**
 * Query-aware compression of long command output (task r-20261203-66; inspired by samuelfaj/distill, which pipes a
 * command's output with a question to a small model, and by dshakes/distil's rule that a digest is only served when it
 * passes its checks and the exact bytes stay one call away).
 *
 * When a new tool result from a command, a test run, a build or a check is longer than {@link DISTILL_MIN_CHARS}, it
 * goes with the user's latest goal and the command to a small local model, which answers with only what matters (the
 * error lines, files, numbers and the exit line). The model sees that short answer; the full original stays on the
 * stored message (`original`, never sent to a model) and comes back with {@link RESTORE_TOOL}.
 *
 * Safety: output with security errors or secrets, output the agent or the user asked for in full, and every answer
 * that fails the checks ({@link checkDistilled}: invented paths, dropped error lines, not shorter) pass unchanged, as
 * does everything while the small model is missing. Off unless the core passes an `ask` (a setting, off by default).
 */

/** Outputs at least this long (characters) are distilled. */
export const DISTILL_MIN_CHARS = 3000;
/** The tool that gives back a distilled output's full original. */
export const RESTORE_TOOL = "full_output";
/** The start of a distilled output (also how the context explorer and the restore count recognise one). */
export const DISTILLED_MARK = "[distilled output";
/** Tools whose output may be distilled: commands, tests, builds, checks (their output is logs and stack traces). */
export const DISTILL_TOOLS: ReadonlySet<string> = new Set(["run_command", "check_code", "build_executable"]);
/** The most characters of an output the small model reads (its context is short): the start and the end. */
const MODEL_CHARS = 24_000;
/** The answer may be at most this share of the original, or it saved too little to be worth the risk. */
const MAX_SHARE = 0.5;
/** The most lines {@link openOriginal} gives for a grep or a tail. */
const MAX_LINES = 200;

/** Asks the small local model; undefined when it is not available (then the output passes unchanged). */
export type DistillAsk = (req: { system: string; user: string; signal: AbortSignal; maxTokens?: number }) => Promise<string | undefined>;

/** What happened to one output. */
export type DistillStep = "distilled" | "passed" | "restored";

/** Why an output was not given to the model at all. */
export type DistillSkip = "short" | "tool" | "asked-full" | "security";

/**
 * Secrets and security errors: never compressed, a summary could hide or reword them. Plain words such as "token"
 * alone are left out on purpose (compilers say "Unexpected token").
 */
const SECURITY = /BEGIN [A-Z ]*PRIVATE KEY|\b(api[_-]?key|secret|passw(or)?d|access[_-]?token|auth[_-]?token)\b\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,}|authorization:|ssh-(rsa|ed25519)\s|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bCVE-\d{4}-\d+|vulnerabilit|security (error|warning|advisory|violation)|\bEACCES\b|\bEPERM\b|permission denied|access is denied|certificate (verify|has expired|error)|self[- ]signed certificate|\bunauthori[sz]ed\b|\b(401|403) (unauthori[sz]ed|forbidden)\b|npm audit/i;

/** The goal asks for the whole output (English and Hebrew). */
const ASKED_FULL = /\b(full|whole|entire|complete|raw|verbatim|unabridged)\s+(output|log|logs|text|trace|stack ?trace)\b|\bword for word\b|פלט מלא|הפלט המלא|את כל הפלט|כל הלוג|הלוג המלא|מילה במילה/i;

/** Lines that carry a failure (kept verbatim: at least one must be in the answer). */
const ERROR_LINE = /\b(error|errors|failed|failure|fail|exception|traceback|panic|fatal|not ok|assertion|undefined reference|segmentation fault)\b|✗|✖|\bE\d{3,5}\b|\bTS\d{4}\b/i;

/** Path-like quotes (`src/a.ts`, `C:\x\y.cpp:12`): every one in the answer must be in the original. */
const PATH = /(?:[A-Za-z]:)?[\w.-]*[/\\][\w./\\-]*\.[A-Za-z]{1,6}(?::\d+){0,2}|\b[\w-]+\.(?:ts|tsx|js|mjs|cjs|py|cs|cpp|h|hpp|c|rs|go|java|kt|json|ya?ml|toml|md)(?::\d+){0,2}\b/g;

/**
 * Whether an output should go to the small model, and if not, why.
 *
 * @param tool - The tool's name.
 * @param args - The call's arguments (`full: true` asks for the whole output).
 * @param output - The tool's output.
 * @param goal - The user's latest message.
 * @param minChars - The threshold (default {@link DISTILL_MIN_CHARS}).
 * @returns Undefined to distill, or the reason to send it unchanged.
 */
export function distillSkip(tool: string, args: Record<string, unknown>, output: string, goal: string, minChars = DISTILL_MIN_CHARS): DistillSkip | undefined {
  if (!DISTILL_TOOLS.has(tool)) return "tool";
  if (output.length < minChars) return "short";
  if (args.full === true || args.raw === true || ASKED_FULL.test(goal)) return "asked-full";
  if (SECURITY.test(output) || SECURITY.test(String(args.command ?? ""))) return "security";
  return undefined;
}

/**
 * The output as the small model reads it: whole when it fits, else its start and its end (where the summary and the
 * exit code are), with a marker between.
 *
 * @param output - The full output.
 * @param max - The most characters.
 */
export function clipForModel(output: string, max = MODEL_CHARS): string {
  if (output.length <= max) return output;
  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${output.slice(0, head)}\n… [${output.length - max} characters left out] …\n${output.slice(-tail)}`;
}

/** The small model's instructions (English: command output is English; the goal may be Hebrew). */
export const DISTILL_SYSTEM = [
  "You shorten the output of a command for a coding agent. Answer only with the lines it needs for its goal.",
  "Rules:",
  "- Copy error lines, file paths, line numbers, test names and numbers exactly as they appear. Never reword them, never invent any.",
  "- Keep every distinct error (one line each); drop progress bars, repeated lines, passing tests and download logs.",
  "- If the command succeeded and nothing matters, answer with one line saying so and its result numbers.",
  "- No introduction, no advice, no markdown headings. At most 30 lines.",
].join("\n");

/**
 * The small model's message.
 *
 * @param goal - The user's latest message.
 * @param command - The command or tool that ran.
 * @param output - The full output (clipped here).
 */
export function distillUser(goal: string, command: string, output: string): string {
  return `Agent's goal: ${goal.replace(/\s+/g, " ").slice(0, 600)}\nCommand: ${command.slice(0, 300)}\n\nOutput:\n${clipForModel(output)}`;
}

/** @returns The output's last non-empty line (the exit code, the pass/fail count). */
export function exitLine(output: string): string {
  const lines = output.trimEnd().split("\n");
  return (lines.findLast((l) => l.trim()) ?? "").trim().slice(0, 300);
}

/**
 * Checks a small model's answer against the original: not empty, much shorter, every path it quotes is really in the
 * output, and (when the output has error lines) at least one error line kept word for word.
 *
 * @param answer - The model's answer.
 * @param output - The original.
 * @returns Undefined when good, or why it is not.
 */
export function checkDistilled(answer: string, output: string): string | undefined {
  const a = answer.trim();
  if (!a) return "empty";
  if (a.length > output.length * MAX_SHARE) return "not shorter";
  for (const p of a.match(PATH) ?? []) if (!output.includes(p)) return `invented path ${p}`;
  const errors = output.split("\n").map((l) => l.trim()).filter((l) => l.length >= 8 && ERROR_LINE.test(l));
  if (errors.length && !errors.some((l) => a.includes(l.slice(0, 60)))) return "no error line kept";
  return undefined;
}

/**
 * The text the agent's model sees for a distilled output.
 *
 * @param id - The tool call id (the restore id).
 * @param answer - The checked answer.
 * @param output - The original.
 */
export function formatDistilled(id: string, answer: string, output: string): string {
  const last = exitLine(output);
  const body = answer.trim();
  return `${DISTILLED_MARK} ${id}: ${output.length} characters shortened by a local model for your goal; exact text: ${RESTORE_TOOL} id "${id}"]\n${body}${last && !body.includes(last) ? `\n${last}` : ""}`;
}

/** The result of {@link distillOutput}. */
export interface Distilled {
  /** What the agent's model reads. */
  content: string;
  /** `distilled`, or `passed` when the model was asked but its answer was not used. */
  step?: Exclude<DistillStep, "restored">;
  /** Why it was not distilled. */
  reason?: string;
}

/**
 * Distills one output when it should be, else gives it back unchanged.
 *
 * @param o.id - The tool call id.
 * @param o.tool - The tool's name.
 * @param o.args - The call's arguments.
 * @param o.output - The full output.
 * @param o.goal - The user's latest message.
 * @param o.ask - The small model.
 * @param o.minChars - The threshold.
 * @param o.signal - Stops the call.
 */
export async function distillOutput(o: { id: string; tool: string; args: Record<string, unknown>; output: string; goal: string; ask: DistillAsk; minChars?: number; signal: AbortSignal }): Promise<Distilled> {
  const skip = distillSkip(o.tool, o.args, o.output, o.goal, o.minChars);
  if (skip) return { content: o.output, reason: skip };
  const command = typeof o.args.command === "string" ? o.args.command : o.tool;
  let answer: string | undefined;
  try {
    answer = await o.ask({ system: DISTILL_SYSTEM, user: distillUser(o.goal, command, o.output), signal: o.signal });
  } catch (err) {
    return { content: o.output, step: "passed", reason: `model error: ${(err as Error).message.slice(0, 120)}` };
  }
  if (answer === undefined) return { content: o.output, step: "passed", reason: "no local model" };
  const bad = checkDistilled(answer, o.output);
  if (bad) return { content: o.output, step: "passed", reason: bad };
  return { content: formatDistilled(o.id, answer, o.output), step: "distilled" };
}

/**
 * Reads a distilled output's original, like `command_output`: lines matching a pattern, the last lines, or a part
 * from a character on.
 *
 * @param messages - The stored conversation.
 * @param id - The call id from the distilled line.
 * @param opts.from - The first character (default 0).
 * @param opts.tail_lines - Only the last this many lines.
 * @param opts.grep - Only lines matching this pattern (case-insensitive; plain text when it is not a valid pattern).
 * @returns The text the model reads.
 * @throws Error when no distilled output has that id.
 */
export function openOriginal(messages: readonly AgentMessage[], id: string, opts: { from?: number; tail_lines?: number; grep?: string } = {}): string {
  const m = messages.find((x) => x.role === "tool" && x.toolCallId === id && x.original !== undefined);
  if (!m?.original) throw new Error(`No distilled output with id ${id}. Use the id from a "${DISTILLED_MARK} …]" line.`);
  const text = m.original;
  if (opts.grep) {
    let re: RegExp;
    try {
      re = new RegExp(opts.grep, "i");
    } catch {
      re = new RegExp(opts.grep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }
    const hits = text.split("\n").flatMap((l, i) => (re.test(l) ? [`${i + 1}: ${l}`] : []));
    return hits.length ? hits.slice(0, MAX_LINES).join("\n") + (hits.length > MAX_LINES ? `\n… [${hits.length - MAX_LINES} more matches]` : "") : "(no matching lines)";
  }
  if (opts.tail_lines && opts.tail_lines > 0) return text.trimEnd().split("\n").slice(-Math.min(MAX_LINES, Math.floor(opts.tail_lines))).join("\n").slice(-OPEN_CHARS);
  const start = Math.max(0, Math.min(Math.floor(opts.from ?? 0) || 0, text.length));
  const part = text.slice(start, start + OPEN_CHARS);
  const end = start + part.length;
  return end < text.length ? `${part}\n… [characters ${start}-${end} of ${text.length}; the rest: ${RESTORE_TOOL} id "${id}" from ${end}]` : part;
}

/** Distill totals for the usage page. */
export interface DistillTotals {
  /** Outputs given in short. */
  distilled: number;
  /** Outputs the model was asked about but that went through unchanged (no model, low quality). */
  passed: number;
  /** Distilled outputs the agent opened again in full (a sign the short answer missed something). */
  restored: number;
  /** Characters the agent's model did not read (original minus short answer). */
  savedChars: number;
}

/**
 * Adds a conversation's `distill` events to totals.
 *
 * @param events - The conversation's events.
 * @param into - The totals to add to.
 */
export function distillTotals(events: readonly AgentEvent[], into: DistillTotals = { distilled: 0, passed: 0, restored: 0, savedChars: 0 }): DistillTotals {
  for (const e of events) {
    if (e.type !== "distill") continue;
    if (e.step === "distilled") {
      into.distilled++;
      into.savedChars += Math.max(0, e.chars - e.kept);
    } else if (e.step === "passed") into.passed++;
    else if (e.step === "restored") into.restored++;
  }
  return into;
}
