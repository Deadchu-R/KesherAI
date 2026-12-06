/**
 * The "Team answer" chat surface (research gemini-2026-12-01-kesherai-agents-models-talking, "Agent trace"): a
 * `fanout_synthesize` step keeps its hops in the step's surface data (FanoutTrace in @kesher/shared), and the chat shows
 * them as a card in the message and a details panel (FanoutTrace.tsx). Nothing here asks the PC: the trace is stored
 * with the chat, so it opens the same after a reload, on the phone and over remote. No React and no network here, so it
 * is tested on its own.
 */
import { FANOUT_TRACE_KIND, parseFanoutTrace, type FanoutTrace, type FanoutTraceHop } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

export { FANOUT_TRACE_KIND };

/**
 * The item a `fanout_synthesize` step made.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data.
 * @returns The item (its data is the checked trace), or undefined when the step is not one.
 */
export function fanoutFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "fanout_synthesize" || !ok || extra?.surface?.kind !== FANOUT_TRACE_KIND) return undefined;
  const t = parseFanoutTrace(extra.surface.data);
  if (!t) return undefined;
  return { kind: FANOUT_TRACE_KIND, id: `fanout-${t.at}`, title: t.question.split("\n")[0]!.slice(0, 60), data: JSON.stringify(t) };
}

/**
 * Reads an item's stored trace.
 *
 * @param data - The item's data (JSON).
 * @returns The trace, or undefined when it cannot be read.
 */
export function traceFromData(data: string | undefined): FanoutTrace | undefined {
  try {
    return data ? parseFanoutTrace(JSON.parse(data)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A duration as the card shows it: "850 ms", "12 s", "2:05 min".
 *
 * @param ms - Milliseconds.
 * @param he - Hebrew units.
 * @returns The short text.
 */
export function shortDuration(ms: number, he: boolean): string {
  if (ms < 1000) return he ? `${ms} מ"ש` : `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return he ? `${s} שנ'` : `${s} s`;
  const m = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return he ? `${m} דק'` : `${m} min`;
}

/**
 * A hop's name in the trace.
 *
 * @param h - The hop.
 * @param he - Hebrew.
 * @returns "Planner", "Worker 2" or "Synthesizer" in the language.
 */
export function hopName(h: FanoutTraceHop, he: boolean): string {
  if (h.role === "planner") return he ? "מתכנן" : "Planner";
  if (h.role === "synthesizer") return he ? "כותב התשובה" : "Synthesizer";
  return he ? `עובד ${(h.index ?? 0) + 1}` : `Worker ${(h.index ?? 0) + 1}`;
}

/**
 * Workers in their own order (they may finish out of order when two run at once), the planner first and the
 * synthesizer last.
 *
 * @param hops - The hops in the order they finished.
 * @returns A new list for showing.
 */
export function orderedHops(hops: readonly FanoutTraceHop[]): FanoutTraceHop[] {
  const rank = (h: FanoutTraceHop) => (h.role === "planner" ? -1 : h.role === "synthesizer" ? 1000 : (h.index ?? 0));
  return [...hops].sort((a, b) => rank(a) - rank(b));
}
