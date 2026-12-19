/** The VRAM check the server made from a GGUF file's header before the download (`/api/downloads/plan` `vram`). */
export interface VramFit {
  fit: "gpu" | "partial" | "too-big" | "unknown";
  needGb: number;
  weightsGb: number;
  kvGb: number;
  contextTokens: number;
  trainedContext: number;
  maxGpuContext: number;
  layers: number;
  moe: boolean;
}

/** One line for the download box: what it says and how it is shown. */
export interface VramLine {
  he: string;
  en: string;
  /** `ok`: all on the graphics card; `warn`: part in system memory; `bad`: too big. */
  tone: "ok" | "warn" | "bad";
}

/** "8k", "128k" for a token count. */
const k = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)}k` : String(n));

/**
 * Words for the header's VRAM check: whether the model runs on the graphics card at the context KesherAI starts it
 * with, what the memory goes to (weights + context memory), and the largest context that still fits on the card.
 *
 * @param v - The server's check.
 * @returns The line, or undefined for an unknown fit.
 */
export function vramLine(v: VramFit): VramLine | undefined {
  const parts = `${v.weightsGb.toFixed(1)} + ${v.kvGb.toFixed(1)} GB`;
  const ctx = k(v.contextTokens);
  const max = v.maxGpuContext > 0 ? k(v.maxGpuContext) : "";
  if (v.fit === "gpu") {
    return {
      tone: "ok",
      he: `נכנס כולו לכרטיס המסך בהקשר ${ctx} (${parts} זיכרון הקשר)${max ? `; עד ${max} טוקנים עדיין על הכרטיס` : ""}.`,
      en: `Fits the graphics card at a ${ctx} context (${parts} context memory)${max ? `; up to ${max} tokens still on the card` : ""}.`,
    };
  }
  if (v.fit === "partial") {
    return {
      tone: "warn",
      he: `לא נכנס כולו לכרטיס המסך בהקשר ${ctx} (צריך ${v.needGb.toFixed(1)} GB): חלק ירוץ מזיכרון המחשב, לאט יותר.${max ? ` בהקשר של עד ${max} הוא נכנס כולו.` : ""}${v.moe ? " מודל מומחים: המומחים יכולים לחכות בזיכרון המחשב." : ""}`,
      en: `Does not fit the graphics card whole at a ${ctx} context (needs ${v.needGb.toFixed(1)} GB): part runs from system memory, slower.${max ? ` Up to a ${max} context it fits whole.` : ""}${v.moe ? " Mixture of experts: the experts can wait in system memory." : ""}`,
    };
  }
  if (v.fit === "too-big") {
    return {
      tone: "bad",
      he: `גדול מדי למחשב הזה: צריך ${v.needGb.toFixed(1)} GB בהקשר ${ctx}, יותר מכרטיס המסך והזיכרון יחד.`,
      en: `Too big for this computer: it needs ${v.needGb.toFixed(1)} GB at a ${ctx} context, more than the graphics card and memory together.`,
    };
  }
  return undefined;
}
