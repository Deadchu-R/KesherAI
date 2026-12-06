/**
 * Multi-agent "debate / critic" mode, stage 1 (research 1.12, "models talking to each other"): for one chat turn a
 * planner writes a short plan, the worker (the chat's own model) answers with the plan in mind, and a critic checks the
 * answer and either accepts it or sends one list of fixes back to the worker. It is deliberately small and capped:
 *  - a total token budget for everything the helpers write (planner, critic, revisions); when it runs out the current
 *    answer stands;
 *  - at most `maxRevisions` revisions (default 1);
 *  - turns that call tools pass through untouched (the critic judges final answers, not steps);
 *  - the critic gets only the question and the answer, never the whole history (the research: a critic without new
 *    evidence only helps when it is a different model or has a tool; here it is another model when the user picks one).
 * The answer is held back until the critic is done, so a chat with this on shows the final answer, not the first draft.
 */
import type { AgentMessage } from "@kesher/shared";
import type { ModelTurn } from "./session.js";

/** The settings of one debate wrapper. */
export interface DebateOptions {
  /** The model that writes the plan. */
  planner: ModelTurn;
  /** The model that checks the answer. */
  critic: ModelTurn;
  /** Most tokens the planner, the critic and the revisions may write in one turn together (default 1500). */
  tokenBudget?: number;
  /** Most revisions after the critic's first check (default 1). */
  maxRevisions?: number;
  /**
   * Stage 2: facts the critic should weigh, found without a model (e.g. {@link quoteEvidence} against the files the
   * answer relied on, or the output of a test run). Called with the answer; a thrown error or an empty string means
   * no evidence. The text is cut to 1,500 characters before it reaches the critic. The second argument is the
   * conversation so far (see {@link toolOutputSources} for the texts the answer relied on).
   */
  evidence?: (answer: string, messages: readonly AgentMessage[]) => string | Promise<string>;
  /**
   * Called once a turn's answer has been shown, when the critic really checked it (not when the debate was off, the
   * turn ended in tool calls, or the budget ran out first). `revised` says whether the critic's findings changed the answer.
   */
  onChecked?: (info: { revised: boolean }) => void;
}

/** Model-name families the critic picker tells apart (the first match in a model id wins). */
const FAMILIES = ["qwen", "llama", "gemma", "mistral", "mixtral", "deepseek", "phi", "glm", "gpt", "claude", "gemini", "dicta", "hebatron", "granite", "command", "olmo", "smollm", "minimax", "kimi"] as const;

/**
 * The family of a model id: `qwen` for `llamacpp/Qwen3.6-27B-Q4_K_M.gguf`. Unknown names are their own family (the
 * first word), so two unknown models are not taken for the same family unless they start alike.
 *
 * @param id - A model id or file name.
 * @returns A lower-case family name, or "" for an empty id.
 */
export function modelFamily(id: string): string {
  const name = id.toLowerCase().split(/[/\\]/).pop() ?? "";
  const known = FAMILIES.find((f) => name.includes(f));
  return known ?? (/^[a-z]+/.exec(name)?.[0] ?? "");
}

/**
 * The default critic: a ready model from another family than the worker (a critic of the same family shares its blind
 * spots). Same-family models are never chosen; with nothing different, undefined (the caller uses the worker's own).
 *
 * @param workerId - The chat's model id.
 * @param candidates - Ready models, best first (the caller orders them; local before cloud).
 * @returns The first candidate of a different family, or undefined.
 */
export function pickCriticModel(workerId: string, candidates: readonly string[]): string | undefined {
  const mine = modelFamily(workerId);
  return candidates.find((c) => c !== workerId && modelFamily(c) !== mine);
}

/**
 * Evidence for the critic from quotes: every longer quoted passage in the answer ("...", «...», “...”) must appear in
 * one of the sources (whitespace and case ignored). Quotes that do not are listed, so the critic checks what is made up.
 *
 * @param answer - The worker's answer.
 * @param sources - Texts the answer was meant to rely on (files read, search results).
 * @returns One line per quote not found, or "" when all were found or there is nothing to check.
 */
export function quoteEvidence(answer: string, sources: readonly string[]): string {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  const haystack = sources.map(norm);
  if (!haystack.length) return "";
  const missing: string[] = [];
  for (const m of answer.matchAll(/"([^"\n]{20,300})"|«([^»\n]{20,300})»|“([^”\n]{20,300})”/g)) {
    const q = m[1] ?? m[2] ?? m[3] ?? "";
    if (!haystack.some((h) => h.includes(norm(q))) && !missing.includes(q)) missing.push(q);
  }
  return missing.slice(0, 5).map((q) => `Quote not found in the sources: "${q.slice(0, 120)}"`).join("\n");
}

/** A claim that checks passed (English or Hebrew). */
const PASS_CLAIM = /\b(all )?(the )?(tests?|checks?|lint|typecheck|build)\b[^.\n]{0,40}\b(pass(ed|es|ing)?|green|clean|succe(ed|eded|ssful))\b|\bno (errors|failures)\b|(הבדיקות|הטסטים|הבנייה)[^.\n]{0,30}(עברו|עוברים|הצליחה)/i;

/** Signs that a test, lint or compile run failed: node:test "# fail 2", "FAIL", "N failed", eslint "N problems", tsc "error TS1234". */
const FAIL_MARK = /^# fail [1-9]|\bFAIL\b|\b[1-9]\d* (tests? )?failed\b|✖ [1-9]\d* problems?|\berror TS\d+/m;

/** What a test, lint or compile run looks like (so an unrelated tool output is not read as a run). */
const RUN_MARK = /^# (tests|pass|fail) \d+|\berror TS\d+|\d+ (problems?|passed|failed)|✖ \d+ problems?|\bFAIL\b/m;

/**
 * Evidence from a test or lint run: when the answer says the checks pass but the newest run in this conversation
 * (the first source that looks like a test, lint or compile output) shows failures, the critic is told so. Silent
 * when the answer claims nothing, when no run is in the sources, or when the newest run was clean.
 *
 * @param answer - The worker's answer.
 * @param sources - Tool outputs of the chat, newest first (see {@link toolOutputSources}).
 * @returns One line naming the failing run, or "".
 */
export function runEvidence(answer: string, sources: readonly string[]): string {
  if (!PASS_CLAIM.test(answer)) return "";
  const run = sources.find((s) => RUN_MARK.test(s));
  if (!run || !FAIL_MARK.test(run)) return "";
  const line = run.split("\n").find((l) => FAIL_MARK.test(l)) ?? "";
  return `The answer says the checks pass, but the latest test/lint run in this chat failed: ${line.trim().slice(0, 160)}`;
}

/**
 * The texts an answer could have relied on: what the tools returned in this conversation (a file read, a search
 * result), the full output when the model was shown a shortened one. The newest come first and the total is capped,
 * so a long chat does not make the quote check slow.
 *
 * @param messages - The conversation so far.
 * @param maxChars - Most characters kept in all (default 200,000).
 * @returns One text per tool result, newest first.
 */
export function toolOutputSources(messages: readonly AgentMessage[], maxChars = 200_000): string[] {
  const out: string[] = [];
  let left = maxChars;
  for (let i = messages.length - 1; i >= 0 && left > 0; i--) {
    const m = messages[i]!;
    if (m.role !== "tool") continue;
    const text = (m.original ?? m.content).slice(0, left);
    if (!text) continue;
    out.push(text);
    left -= text.length;
  }
  return out;
}

/** What the critic decided. */
export interface Verdict {
  ok: boolean;
  /** What to fix (empty when ok). */
  fixes: string;
}

/** The planner's instructions: a plan of at most 5 short lines, nothing else. */
const PLANNER_SYSTEM = "You are the planner. Read the user's request and write a plan of at most 5 short numbered lines for answering it well: what to check, what to include, what to avoid. Write in the user's language. No answer, no preamble.";
/** The critic's instructions: one line verdict, then the fixes. */
const CRITIC_SYSTEM = "You are the critic. Check the answer against the request: mistakes, missing parts, wrong language, things made up. Reply with exactly `OK` when it is good. Otherwise reply `FIX:` and then at most 5 short lines saying what to change. Do not rewrite the answer.";

/**
 * Reads the critic's reply: `OK` (alone or first) accepts; `FIX:` followed by lines asks for a revision. Anything else
 * with text counts as fixes (the safe side: the worker sees it), and an empty reply accepts.
 *
 * @param text - What the critic wrote.
 */
export function parseVerdict(text: string): Verdict {
  const t = text.trim();
  if (!t || /^ok\b[\s.!]*$/i.test(t)) return { ok: true, fixes: "" };
  const m = /^fix:?\s*([\s\S]*)$/i.exec(t);
  const fixes = (m ? m[1]! : t).trim();
  return fixes ? { ok: false, fixes } : { ok: true, fixes: "" };
}

/** Rough tokens of a text (4 characters each) for budgeting when the provider reports no usage. */
const guess = (s: string) => Math.ceil(s.length / 4);

/**
 * Wraps a model with the planner, worker, critic loop. Streaming is held back for a turn that is checked.
 *
 * @param worker - The chat's own model turn.
 * @param opts - The planner, the critic and the caps; `enabled` is read at every turn so a setting change applies at once.
 * @param enabled - Whether the mode is on right now.
 * @returns A model turn with the same shape, to use in place of `worker`.
 */
export function debateTurn(worker: ModelTurn, opts: DebateOptions, enabled: () => boolean): ModelTurn {
  return async (request, signal, onText) => {
    const maxRevisions = opts.maxRevisions ?? 1;
    // Off, or mid-tool-loop (the last message is a tool result): pass through with streaming.
    const last = request.messages[request.messages.length - 1];
    if (!enabled() || !last || last.role !== "user") return worker(request, signal, onText);
    let budget = opts.tokenBudget ?? 1500;
    const spend = (usage: { outputTokens?: number } | undefined, text: string) => {
      budget -= usage?.outputTokens ?? guess(text);
    };
    const ask = async (model: ModelTurn, system: string, user: string) => {
      const r = await model({ messages: [{ role: "system", content: system }, { role: "user", content: user }], tools: [], maxTokens: Math.max(64, Math.min(400, budget)) }, signal, () => undefined);
      spend(r.usage, r.text);
      return r.text.trim();
    };
    const question = typeof last.content === "string" ? last.content : "";
    let checked = false;
    let revisedAnswer = false;
    let messages = request.messages;
    if (question && budget > 100) {
      const plan = await ask(opts.planner, PLANNER_SYSTEM, question).catch(() => "");
      // The plan rides on the user's message: some chat templates only allow a system message first.
      if (plan) messages = [...messages.slice(0, -1), { ...last, content: `${question}\n\n[Plan for this answer; follow it, do not mention it]\n${plan}` }];
    }
    // The worker's first answer is held back; a turn that ends in tool calls is handed on as it is.
    let out = await worker({ ...request, messages }, signal, () => undefined);
    for (let round = 0; round < maxRevisions && budget > 100 && !out.toolCalls.length && out.text.trim(); round++) {
      const facts = opts.evidence ? await (async () => opts.evidence!(out.text, messages))().catch(() => "") : "";
      const evidence = facts.trim() ? `\n\nEvidence found without a model (trust it over the answer):\n${facts.trim().slice(0, 1500)}` : "";
      const verdict = parseVerdict(await ask(opts.critic, CRITIC_SYSTEM, `Request:\n${question}\n\nAnswer:\n${out.text}${evidence}`).catch(() => "OK"));
      checked = true;
      if (verdict.ok) break;
      const revised = await worker({ ...request, messages: [...messages, { role: "assistant", content: out.text }, { role: "user", content: `A reviewer found these problems. Write the corrected answer only.\n${verdict.fixes}` }] }, signal, () => undefined);
      spend(revised.usage, revised.text);
      if (!revised.text.trim()) break;
      out = { ...out, text: revised.text, toolCalls: revised.toolCalls, ...(revised.usage ? { usage: revised.usage } : {}) };
      revisedAnswer = true;
    }
    if (out.text) onText(out.text);
    if (checked) opts.onChecked?.({ revised: revisedAnswer });
    return out;
  };
}
