import { fanoutSynthesize, type AgentTool, type FanoutHop } from "@kesher/agent";
import type { DelegateOptions } from "./delegate.js";

/**
 * The lead's `fanout_synthesize` tool (research 1.12, "models talking to each other"): the chat's model hands a
 * question to a planner -> small isolated workers -> synthesizer run (packages/agent/src/fanout.ts) and gets one
 * answer back. Every hop is shown as live progress on the tool's card (desktop, phone and remote alike) and listed
 * under the answer, so the user sees who did what. Nothing here gives a role tools; it is for questions that need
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
 * The `fanout_synthesize` tool.
 *
 * @param o - The chat's side, as for delegate: `currentModel` plans and writes, the research role's model (`modelFor`) works.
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
      // The workers use the research role's model from Settings (the user's choice), else the chat's.
      const workerId = o.modelFor ? (await o.modelFor({ kind: "research" })).modelId : lead;
      const leadTurn = o.turnFor(lead);
      const r = await fanoutSynthesize(
        question,
        {
          planner: leadTurn,
          worker: workerId === lead ? leadTurn : o.turnFor(workerId),
          synthesizer: leadTurn,
          ...(typeof input.workers === "number" ? { workers: input.workers } : {}),
          onHop: (h) => ctx.progress?.(hopLine(h)),
        },
        ctx.signal,
      );
      if (ctx.signal.aborted) throw new Error("Stopped.");
      if (!r.answer) return { output: "No worker produced anything. Tell the user, and answer from your own knowledge or offer to narrow the question." };
      return { output: `${r.answer}\n\nSteps (${r.reports.length} of ${r.hops.filter((h) => h.role === "worker").length} workers reported):\n${hopsSummary(r.hops)}` };
    },
  };
}
