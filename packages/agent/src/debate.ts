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
    let messages = request.messages;
    if (question && budget > 100) {
      const plan = await ask(opts.planner, PLANNER_SYSTEM, question).catch(() => "");
      // The plan rides on the user's message: some chat templates only allow a system message first.
      if (plan) messages = [...messages.slice(0, -1), { ...last, content: `${question}\n\n[Plan for this answer; follow it, do not mention it]\n${plan}` }];
    }
    // The worker's first answer is held back; a turn that ends in tool calls is handed on as it is.
    let out = await worker({ ...request, messages }, signal, () => undefined);
    for (let round = 0; round < maxRevisions && budget > 100 && !out.toolCalls.length && out.text.trim(); round++) {
      const verdict = parseVerdict(await ask(opts.critic, CRITIC_SYSTEM, `Request:\n${question}\n\nAnswer:\n${out.text}`).catch(() => "OK"));
      if (verdict.ok) break;
      const revised = await worker({ ...request, messages: [...messages, { role: "assistant", content: out.text }, { role: "user", content: `A reviewer found these problems. Write the corrected answer only.\n${verdict.fixes}` }] }, signal, () => undefined);
      spend(revised.usage, revised.text);
      if (!revised.text.trim()) break;
      out = { ...out, text: revised.text, toolCalls: revised.toolCalls, ...(revised.usage ? { usage: revised.usage } : {}) };
    }
    if (out.text) onText(out.text);
    return out;
  };
}
