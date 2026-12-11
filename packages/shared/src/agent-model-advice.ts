/**
 * Default-model advice for agent chats (WORK_LIST "Chats like Claude": prefer a dense 27B over a 35B-A3B MoE).
 * Measured on Roee's PC (29.11, 0.6.525, 15 chat checks each): Qwen3.8-27B (dense) passed 15/15, Qwen3.6-35B-A3B
 * (mixture of experts) 14/15 (it wrote a file before asking first), at the same speed on those short checks. So the
 * model picker shows a one-line note when a mixture-of-experts model is picked and a dense model of about that size is
 * also in the list. Pure (no I/O).
 */

/** The bilingual note. */
export interface AgentModelAdvice {
  he: string;
  en: string;
  /** The dense model the note names (its id), when one is in the list. */
  denseId?: string;
}

/** "35B-A3B", "30b_a3b", "A22B" style active-parameter tags, or the word MoE. */
const MOE_RE = /(?:^|[^a-z0-9])a\d+(?:\.\d+)?b(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])moe(?:[^a-z0-9]|$)/i;

/** The total size in billions written in a name ("Qwen3.8-27B-Q4" → 27); the first "<n>B" not preceded by "A". */
export function paramsOf(name: string): number | undefined {
  const m = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?:[^a-z0-9]|$)/i.exec(name);
  return m ? Number(m[1]) : undefined;
}

/**
 * Whether a model name reads as a mixture-of-experts model ("Qwen3.6-35B-A3B", "Mixtral MoE").
 *
 * @param name - The model's id or name.
 */
export function isMoeName(name: string): boolean {
  return MOE_RE.test(name);
}

/**
 * The note for the model picker, or null when there is nothing to say: the picked model is not a mixture-of-experts
 * model, or it is not a model that runs here (cloud models are not measured), or no dense model of 20-40B is offered.
 *
 * @param picked - The picked model (id, name, where it runs).
 * @param offered - Every chat model the picker offers (same shape).
 * @returns The bilingual note naming the dense model, or null.
 */
export function agentModelAdvice(
  picked: { id: string; name?: string; location?: string } | undefined,
  offered: ReadonlyArray<{ id: string; name?: string; location?: string }>,
): AgentModelAdvice | null {
  if (!picked || picked.location === "cloud") return null;
  if (!isMoeName(`${picked.id} ${picked.name ?? ""}`)) return null;
  let best: { id: string; name: string; size: number } | undefined;
  for (const m of offered) {
    if (m.id === picked.id || m.location === "cloud") continue;
    const name = m.name ?? m.id;
    if (isMoeName(`${m.id} ${name}`)) continue;
    const size = paramsOf(name) ?? paramsOf(m.id);
    if (size === undefined || size < 20 || size > 40) continue;
    // Closest to 27B wins (the measured size); a tie keeps the first one listed.
    if (!best || Math.abs(size - 27) < Math.abs(best.size - 27)) best = { id: m.id, name, size };
  }
  if (!best) return null;
  return {
    he: `למשימות סוכן (כלים, קבצים) עדיף מודל צפוף: ${best.name} עבר 15/15 בבדיקות הצ'אט, ומודל MoE עבר 14/15.`,
    en: `For agent work (tools, files) a dense model is better: ${best.name} passed 15/15 chat checks, an MoE 14/15.`,
    denseId: best.id,
  };
}
