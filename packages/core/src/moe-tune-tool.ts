/**
 * The chat's `tune_model` tool (docs/WORK_LIST.md #58): "tune this model for my PC". It does what the Models > gear
 * button "Tune for this PC" does, through the same route (`POST /api/models/moe-tune`), so there is one code path: the
 * plan is read from the GGUF header (no model loads), saved to the model's settings, and with `measure` a short
 * benchmark runs (a few minutes, the chat model unloaded meanwhile). The route refuses while a game runs, with the
 * plain game text (game-signal.ts `gameBlockedMessage`); this tool passes that refusal on in the chat's language.
 */
import type { AgentTool } from "@kesher/agent";

/** What the tool needs from the server. */
export interface TuneToolDeps {
  /** The local GGUF files (path and file name). */
  models: () => Promise<Array<{ path: string; name: string }>>;
  /** Calls the tuning route. */
  post: (body: { modelPath: string; sweep: boolean }) => Promise<{ status: number; json: Record<string, unknown> }>;
}

/** The one line the model gets about the tool. */
export const TUNE_NOTE = "Tuning: tune_model plans how a mixture-of-experts model runs best on this PC (how many expert layers stay on the processor) and saves it to that model's settings; with measure=true it also benchmarks for a few minutes. It loads no model for the plan and is refused while a game runs.";

/**
 * Finds the model the user named.
 *
 * @param list - The local GGUF files.
 * @param text - A file name, part of it, or a full path.
 * @returns The one file, or a message saying none/many matched.
 */
export function pickModel(list: ReadonlyArray<{ path: string; name: string }>, text: string): { path: string; name: string } | string {
  const q = text.trim().toLowerCase();
  if (!q) return "Say which model to tune (its file name).";
  const exact = list.filter((m) => m.path.toLowerCase() === q || m.name.toLowerCase() === q || m.name.toLowerCase().replace(/\.gguf$/, "") === q);
  const hits = exact.length ? exact : list.filter((m) => m.name.toLowerCase().includes(q));
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) return `No local model matches "${text.slice(0, 80)}".`;
  return `Several models match "${text.slice(0, 80)}": ${hits.slice(0, 6).map((m) => m.name).join(", ")}. Name one.`;
}

/**
 * The tool.
 *
 * @param d - Where the models and the route come from.
 * @returns `tune_model`.
 */
export function tuneTools(d: TuneToolDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "tune_model",
        description: "Tune a local mixture-of-experts GGUF model for this PC: reads its header, plans how many expert layers stay on the processor, and saves the result in the model's load settings. measure=true also benchmarks a few values (a few minutes). Refused while a game is running. Dense models have nothing to tune.",
        inputSchema: { type: "object", properties: { model: { type: "string", description: "The model's file name (or part of it)." }, measure: { type: "boolean", description: "Also measure (a few minutes). Default false." } }, required: ["model"] },
      },
      askFirst: (input) => (input.measure === true ? "Tuning will unload the chat model and benchmark for a few minutes." : undefined),
      async run(input) {
        const picked = pickModel(await d.models(), String(input.model ?? ""));
        if (typeof picked === "string") return { output: picked };
        const r = await d.post({ modelPath: picked.path, sweep: input.measure === true });
        const j = r.json as { error?: string; he?: string; game?: boolean; dense?: boolean; plan?: { nCpuMoe: number; fits: boolean; reason: { en: string } }; run?: { steps: number } | null };
        if (r.status >= 400) return { output: j.game ? `Not now: ${j.error} / ${j.he ?? ""}` : `Not tuned: ${j.error ?? "the tuning failed"}` };
        const plan = j.plan!;
        const text = `Tuned ${picked.name}: ${plan.nCpuMoe} expert layers on the processor${plan.fits ? "" : " (may not fit in memory)"}. ${plan.reason.en}${j.run ? ` Measuring ${j.run.steps} values now; the best one is saved when it ends.` : " Not measured."}`;
        return { output: text };
      },
    },
  ];
}
