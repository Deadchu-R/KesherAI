/**
 * `fanout_synthesize` (research 1.12, "models talking to each other"): a planner splits a request into 3-6 small
 * read-only questions, workers answer them in isolated contexts (each sees only its own question and the request, never
 * the chat history or each other), and a synthesizer writes one answer from their typed reports (role-report.ts).
 *  - local models share one GPU, so at most 2 workers run at once (default 1) and the caller can give each role its
 *    own model turn (a different family as worker and synthesizer catches more);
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
  /** How many times this hop was retried after a failure (0 = first try succeeded or was not retried). */
  retries?: number;
  /** The last error message that triggered a retry or escalation, trimmed to keep prompts small. */
  lastError?: string;
  /** The worker escalated to the fallback/stronger model after exhausting retries. */
  escalated?: boolean;
}

/** The roles and caps of one fan-out. */
export interface FanoutOptions {
  planner: ModelTurn;
  worker: ModelTurn;
  synthesizer: ModelTurn;
  /** A stronger/fallback model tried after a worker exhausts its retries; when unset, the slice is marked failed and left for review. */
  escalateWorker?: ModelTurn;
  /** How many small questions to ask for, clamped to 3-6 (default 3). */
  workers?: number;
  /** How many workers run at once, clamped to 1-2 (default 1: one local GPU). */
  concurrency?: number;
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
  const slots = clampInt(opts.concurrency, 1, 2, 1);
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
      const MAX_RETRIES = 2;
      const trimError = (err: unknown): string => {
        const raw = err instanceof Error ? err.message : String(err);
        const line = raw.split(/\r?\n/)[0]?.trim() ?? "";
        return line.length > 240 ? `${line.slice(0, 237)}…` : line || "unknown error";
      };
      const runWorker = async (model: ModelTurn, subtask: string, tokens: number): Promise<string> =>
        ask(model, `You are a researcher answering one small question for a larger request. You see only this question and the request. ${ROLE_REPORT_INSTRUCTION}`, `Request:\n${question}\n\nYour question:\n${subtask}`, tokens, ROLE_REPORT_SCHEMA);
      const lane = async () => {
        while (!signal.aborted) {
          const i = next++;
          if (i >= subtasks.length) return;
          const subtask = subtasks[i]!;
          let retries = 0;
          let lastError: string | undefined;
          let text = "";
          let report: RoleReport | undefined;
          let failed = false;
          let escalated = false;
          while (!signal.aborted) {
            try {
              text = await runWorker(opts.worker, subtask, opts.workerTokens ?? 400);
              report = roleReportOrText(text);
              if (report.findings.length) reports[i] = report;
              break;
            } catch (err) {
              lastError = trimError(err);
              retries++;
              if (retries <= MAX_RETRIES) continue;
              if (opts.escalateWorker) {
                escalated = true;
                try {
                  text = await runWorker(opts.escalateWorker, subtask, opts.workerTokens ?? 400);
                  report = roleReportOrText(text);
                  if (report.findings.length) reports[i] = report;
                  failed = false;
                } catch (escErr) {
                  lastError = trimError(escErr);
                  failed = true;
                }
              } else {
                failed = true;
              }
              break;
            }
          }
          hop({ role: "worker", index: i, subtask, text: failed ? "" : text, report, failed: failed && !report?.findings.length, retries: Math.max(0, retries - 1), lastError, escalated });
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
