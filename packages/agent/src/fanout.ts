/**
 * `fanout_synthesize` (research 1.12, "models talking to each other"): a planner splits a request into 3-6 small
 * read-only questions, workers answer them in isolated contexts (each sees only its own question and the request, never
 * the chat history or each other), and a synthesizer writes one answer from their typed reports (role-report.ts).
 *  - a local model answers one worker at a time (one GPU, one RAM) while the cloud runs four — a Semaphore gates every
 *    worker — and the caller can give each role its own model turn (a different family as worker and synthesizer
 *    catches more);
 *  - nothing here gives a role tools: a caller that wants read-only tools wraps the worker's model turn;
 *  - every hop is reported through `onHop` so it can be stored and inspected, and a failing worker only loses its own hop.
 */
import type { ModelTurn } from "./session.js";
import { ROLE_REPORT_INSTRUCTION, ROLE_REPORT_SCHEMA, formatRoleReport, roleReportOrText, type RoleReport } from "./role-report.js";

/** One step of a fan-out, for storing and showing. */
export interface FanoutHop {
  role: "planner" | "worker" | "synthesizer";
  /** The worker's number (0-based) and its small question. */
  index?: number;
  subtask?: string;
  /** What the role wrote, as it wrote it. */
  text: string;
  /** The worker's typed report. */
  report?: RoleReport;
  /** The role failed (its turn threw); `text` is empty. */
  failed?: boolean;
}

/** The roles and caps of one fan-out. */
export interface FanoutOptions {
  planner: ModelTurn;
  worker: ModelTurn;
  synthesizer: ModelTurn;
  /** How many small questions to ask for, clamped to 3-6 (default 3). */
  workers?: number;
  /** How many workers run at once, clamped to 1-4 (default 1 for a local model, 4 for the cloud). */
  concurrency?: number;
  /** The workers' model id as provider/model, to tell a local model (Ollama, localhost) from a cloud one. */
  workerModel?: string;
  /** Most tokens one worker may write (default 400). */
  workerTokens?: number;
  /** Called for every finished hop, in the order they finish. */
  onHop?: (hop: FanoutHop) => void;
}

/** What a fan-out produced. */
export interface FanoutResult {
  /** The synthesizer's answer; empty when no worker produced anything. */
  answer: string;
  hops: FanoutHop[];
  /** The reports the synthesizer was given. */
  reports: RoleReport[];
}

/** Clamps a count option to a range, with a default for anything that is not a number. */
const clampInt = (v: number | undefined, lo: number, hi: number, dflt: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v!))) : dflt);

/** The workers' model id as provider/model: a model that runs on this computer (Ollama, a server on localhost) answers one request at a time. */
const LOCAL_MODEL = /ollama|localhost|11434/i;

/** Runs at most `limit` calls at once: `acquire` waits for a slot and hands back the function that frees it. */
class Semaphore {
  /** How many calls run at once right now. */
  private active = 0;
  /** The calls waiting for a slot; each release wakes the first one. */
  private readonly waiting: Array<() => void> = [];
  /** How many calls may run at once. */
  private readonly limit: number;

  /** @param limit - The most calls that may run at once. */
  constructor(limit: number) {
    this.limit = limit;
  }

  /** Waits until a slot is free. @returns The function that frees the slot — call it in a `finally`. */
  async acquire(): Promise<() => void> {
    while (this.active >= this.limit) await new Promise<void>((free) => this.waiting.push(free));
    this.active++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.active--;
      this.waiting.shift()?.();
    };
  }
}

/**
 * Reads the planner's answer as a list of small questions: JSON `{"subtasks": [...]}`, else numbered or bulleted lines.
 *
 * @param text - What the planner wrote.
 * @param max - The most to keep.
 * @returns Distinct non-empty questions, each cut to 300 characters.
 */
export function parseSubtasks(text: string, max: number): string[] {
  let items: unknown[] = [];
  const m = /\{[\s\S]*\}/.exec(text);
  if (m) {
    try {
      const v = (JSON.parse(m[0]) as { subtasks?: unknown }).subtasks;
      if (Array.isArray(v)) items = v;
    } catch { /* fall back to lines */ }
  }
  if (!items.length) items = text.split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")).filter((l, i, a) => a.length > 1 || l);
  const clean = items.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 300)).filter(Boolean);
  return [...new Set(clean)].slice(0, max);
}

/**
 * Runs the planner, the workers and the synthesizer.
 *
 * @param question - The user's request.
 * @param opts - The three model turns and the caps.
 * @param signal - Stops the run between steps and is passed to every model turn.
 * @returns The answer, every hop and the reports the synthesizer used.
 */
export async function fanoutSynthesize(question: string, opts: FanoutOptions, signal: AbortSignal): Promise<FanoutResult> {
  const n = clampInt(opts.workers, 3, 6, 3);
  // One GPU answers one request at a time — a local model (Ollama, localhost), and an unknown id too, so a run never
  // guesses its way into thrashing the RAM/VRAM — while the cloud's APIs take four (research 1.12, max_parallel).
  const isLocal = !opts.workerModel || LOCAL_MODEL.test(opts.workerModel);
  const gate = new Semaphore(isLocal ? 1 : 4);
  const slots = clampInt(opts.concurrency, 1, 4, isLocal ? 1 : 4);
  const hops: FanoutHop[] = [];
  const hop = (h: FanoutHop) => { hops.push(h); opts.onHop?.(h); };
  const ask = async (model: ModelTurn, system: string, user: string, maxTokens: number, schema?: Record<string, unknown>): Promise<string> => {
    const r = await model({ messages: [{ role: "system", content: system }, { role: "user", content: user }], tools: [], maxTokens, ...(schema ? { jsonSchema: { name: "report", schema } } : {}) }, signal, () => undefined);
    return r.text.trim();
  };

  let subtasks: string[] = [];
  try {
    const plan = await ask(opts.planner, `You are the planner. Split the request into ${n} small independent read-only questions that together cover it. Reply with only JSON: {"subtasks": ["...", "..."]}. Write in the user's language.`, question, 300);
    subtasks = parseSubtasks(plan, n);
    hop({ role: "planner", text: plan });
  } catch {
    hop({ role: "planner", text: "", failed: true });
  }
  // A planner that fails or says nothing useful: the whole request as one question, so the run still answers.
  if (!subtasks.length) subtasks = [question.slice(0, 300)];

  const reports: Array<RoleReport | undefined> = new Array(subtasks.length).fill(undefined);
  let next = 0;
  const lane = async () => {
    while (!signal.aborted) {
      const i = next++;
      if (i >= subtasks.length) return;
      const subtask = subtasks[i]!;
      const release = await gate.acquire();
      try {
        const text = await ask(opts.worker, `You are a researcher answering one small question for a larger request. You see only this question and the request. ${ROLE_REPORT_INSTRUCTION}`, `Request:\n${question}\n\nYour question:\n${subtask}`, opts.workerTokens ?? 400, ROLE_REPORT_SCHEMA);
        const report = roleReportOrText(text);
        if (report.findings.length) reports[i] = report;
        hop({ role: "worker", index: i, subtask, text, report });
      } catch {
        hop({ role: "worker", index: i, subtask, text: "", failed: true });
      } finally {
        release();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(slots, subtasks.length) }, lane));

  const used = reports.filter((r): r is RoleReport => !!r);
  if (!used.length || signal.aborted) return { answer: "", hops, reports: used };
  const body = used.map((r, i) => `Report ${i + 1} (on: ${subtasks[reports.indexOf(r)]}):\n${formatRoleReport(r)}`).join("\n\n");
  let answer = "";
  try {
    answer = await ask(opts.synthesizer, "You are the synthesizer. Write one clear answer to the request from the reports below. Trust findings with higher confidence, mention open questions only when they matter, do not mention the reports or the process. Answer in the user's language.", `Request:\n${question}\n\n${body}`, 1200);
    hop({ role: "synthesizer", text: answer });
  } catch {
    hop({ role: "synthesizer", text: "", failed: true });
  }
  return { answer, hops, reports: used };
}
