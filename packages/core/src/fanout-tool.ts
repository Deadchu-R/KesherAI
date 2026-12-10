import { fanoutSynthesize, type AgentTool, type FanoutHop } from "@kesher/agent";
import { FANOUT_TRACE_KIND, parseFanoutTrace, type FanoutTrace } from "@kesher/shared";
import type { DelegateOptions, HelperModel } from "./delegate.js";
import type { HelperKind } from "./chat-helpers.js";

/**
 * The lead's `fanout_synthesize` tool (research 1.12, "models talking to each other"): the chat's model hands a
 * question to a planner -> small isolated workers -> synthesizer run (packages/agent/src/fanout.ts) and gets one
 * answer back. Every hop is shown as live progress on the tool's card (desktop, phone and remote alike) and listed
 * under the answer, so the user sees who did what; the hops are also stored with the step as a trace (FanoutTrace in
 * the shared package), which the chat shows as a card and a details panel after the run, a reload or on the phone. Nothing here gives a role tools; it is for questions that need
 * several angles from the model's own knowledge, not for work in files (that is `delegate`).
 */

/** One progress line for a finished hop (the tool card's live text). */
export function hopLine(h: FanoutHop): string {
  if (h.role === "planner") return h.failed ? "Planner: failed, asking the whole question\n" : "Planner: split the question\n";
  if (h.role === "worker") return `Worker ${(h.index ?? 0) + 1}: ${h.failed ? "failed" : "done"} - ${(h.subtask ?? "").slice(0, 80)}\n`;
  return h.failed ? "Synthesizer: failed\n" : "Synthesizer: wrote the answer\n";
}

/**
 * The hops as a short list for the model's tool result.
 *
 * @param hops - What the run reported, in order.
 * @returns One line per worker (failed ones marked); empty when there are no workers.
 */
export function hopsSummary(hops: readonly FanoutHop[]): string {
  return hops
    .filter((h) => h.role === "worker")
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((h) => `- ${(h.index ?? 0) + 1}. ${h.failed ? "(failed) " : ""}${(h.subtask ?? "").slice(0, 120)}`)
    .join("\n");
}

/**
 * The run as stored with the chat (the step's `surface`; the chat shows it as the "Team answer" card and panel).
 *
 * @param question - The question that was asked.
 * @param hops - Each finished hop with the model that ran it and when it finished (ms since the start).
 * @param ms - The whole run's time.
 * @param at - When it finished (ms since the epoch).
 * @returns The trace, cut to the stored caps (FANOUT_TRACE_LIMITS).
 */
export function fanoutTrace(question: string, hops: readonly { hop: FanoutHop; model: string; ms: number }[], ms: number, at: number): FanoutTrace | undefined {
  return parseFanoutTrace({
    question,
    at,
    ms,
    hops: hops.map(({ hop, model, ms: t }) => ({
      role: hop.role,
      index: hop.index,
      subtask: hop.subtask,
      model,
      ms: t,
      failed: hop.failed,
      // A worker's report says it better than its raw JSON; the planner's list is shown as its subtasks.
      text: hop.report || hop.role === "planner" ? undefined : hop.text,
      findings: hop.report?.findings,
      confidence: hop.report?.confidence,
      openQuestions: hop.report?.openQuestions,
    })),
  });
}

/**
 * The `fanout_synthesize` tool.
 *
 * @param o - The chat's side, as for delegate: `currentModel` runs a role with no model of its own, `modelFor` resolves each role's model ("build" for the planner and the synthesizer that signs the answer, "research" for the workers).
 * @returns The tool.
 */
export function fanoutTool(o: Pick<DelegateOptions, "currentModel" | "turnFor" | "modelFor">): AgentTool {
  return {
    risk: "safe",
    spec: {
      name: "fanout_synthesize",
      description: "Answers a broad question from several angles: a planner splits it into 3-6 small questions, workers answer each in a clean context (they see only their question), and one clear answer is written from their reports. Use it when a question has several independent parts and the user wants a considered answer, not for work in files or the web (use delegate or deep_research). Give the whole question in the user's language. Afterwards give the user the answer in your own words; the steps are listed in the result.",
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: "The whole question, in the user's language." },
          workers: { type: "integer", minimum: 3, maximum: 6, description: "How many small questions (default 3)." },
        },
        required: ["question"],
      },
    },
    run: async (input, ctx) => {
      const question = typeof input.question === "string" ? input.question.replace(/\s+/g, " ").trim().slice(0, 1200) : "";
      if (!question) throw new Error("Give the question.");
      const lead = o.currentModel();
      if (!lead) throw new Error("No model to run it.");
      // Every role resolves its own model from Settings (research 1.12): the planner and the synthesizer — the critic
      // that signs the answer — take the strong "build" choice, the workers the "research" role's model. A model that
      // still has to be loaded beside or instead of the chat's comes back with `prepare`, which this tool cannot run
      // (it has no helper control), so the chat's model takes that role.
      const roleModel = async (kind: HelperKind): Promise<string> => {
        if (!o.modelFor) return lead;
        let m: HelperModel | undefined;
        try {
          m = await o.modelFor({ kind });
        } catch {
          m = undefined;
        }
        return m && !m.prepare ? m.modelId : lead;
      };
      const plannerId = await roleModel("build");
      const workerId = await roleModel("research");
      const criticId = plannerId;
      const leadTurn = o.turnFor(lead);
      const turnFor = (id: string) => (id === lead ? leadTurn : o.turnFor(id));
      const start = Date.now();
      const done: { hop: FanoutHop; model: string; ms: number }[] = [];
      const r = await fanoutSynthesize(
        question,
        {
          planner: turnFor(plannerId),
          worker: turnFor(workerId),
          synthesizer: turnFor(criticId),
          ...(typeof input.workers === "number" ? { workers: input.workers } : {}),
          workerModel: workerId,
          onHop: (h) => {
            done.push({ hop: h, model: h.role === "planner" ? plannerId : h.role === "worker" ? workerId : criticId, ms: Date.now() - start });
            ctx.progress?.(hopLine(h));
          },
        },
        ctx.signal,
      );
      if (ctx.signal.aborted) throw new Error("Stopped.");
      // The hops are kept with the chat (the step's surface data), so the trace still opens after a reload or on the phone.
      const trace = fanoutTrace(question, done, Date.now() - start, Date.now());
      const surface = trace ? { surface: { kind: FANOUT_TRACE_KIND, data: trace } } : {};
      if (!r.answer) return { output: "No worker produced anything. Tell the user, and answer from your own knowledge or offer to narrow the question.", ...surface };
      return { output: `${r.answer}\n\nSteps (${r.reports.length} of ${r.hops.filter((h) => h.role === "worker").length} workers reported):\n${hopsSummary(r.hops)}`, ...surface };
    },
  };
}
